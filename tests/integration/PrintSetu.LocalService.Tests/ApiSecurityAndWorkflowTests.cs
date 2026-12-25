using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using PrintSetu.Contracts;
using PrintSetu.Data;
using PrintSetu.Data.Entities;
using PrintSetu.LocalService.Security;
using PrintSetu.Printing;

namespace PrintSetu.LocalService.Tests;

public sealed class ApiSecurityAndWorkflowTests : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _tempDir;

    public ApiSecurityAndWorkflowTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-api-tests-{Guid.NewGuid():N}");
    }

    [Fact]
    public async Task EndToEnd_CustomerQrWorkflow_StaffRbac_PairingReplay_AndRevocation()
    {
        FakePrintProvider fakePrinter = new();
        using var factory = CreateFactory(fakePrinter);
        using HttpClient client = factory.CreateClient();

        (string shopId, string slug) = await SeedShopAsync(factory.Services);

        // 1. Public shop endpoint works anonymously, leaks zero secrets, sets security headers.
        HttpResponseMessage shopRes = await client.GetAsync($"/api/v1/public/shops/{slug}");
        Assert.Equal(HttpStatusCode.OK, shopRes.StatusCode);
        Assert.Equal("nosniff", shopRes.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("DENY", shopRes.Headers.GetValues("X-Frame-Options").Single());
        Assert.Contains("no-store", shopRes.Headers.CacheControl?.ToString() ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        PublicShopResponse? shop = await shopRes.Content.ReadFromJsonAsync<PublicShopResponse>(JsonOptions);
        Assert.NotNull(shop);
        Assert.Equal("Shakti Digital Prints", shop.Name);
        Assert.Single(shop.PriceRules);

        // 2. Spoofed upload (.pdf containing executable bytes) rejected safely.
        using (MultipartFormDataContent spoofForm = new())
        {
            ByteArrayContent fakeBytes = new(Encoding.ASCII.GetBytes("MZ-FAKE-EXECUTABLE"));
            spoofForm.Add(fakeBytes, "file", "resume.pdf");
            HttpResponseMessage spoofRes = await client.PostAsync($"/api/v1/public/shops/{slug}/uploads", spoofForm);
            Assert.Equal(HttpStatusCode.BadRequest, spoofRes.StatusCode);
        }

        // 3. Valid PDF upload succeeds and returns documentId + HMAC uploadToken.
        byte[] pdfBytes = TestPageGenerator.CreateTestPagePdf("Shakti Digital Prints", "Office B&W", DateTimeOffset.UtcNow);
        UploadDocumentResponse upload;
        using (MultipartFormDataContent pdfForm = new())
        {
            pdfForm.Add(new ByteArrayContent(pdfBytes), "file", "../../evil/report.pdf");
            HttpResponseMessage uploadRes = await client.PostAsync($"/api/v1/public/shops/{slug}/uploads", pdfForm);
            Assert.Equal(HttpStatusCode.Created, uploadRes.StatusCode);
            upload = (await uploadRes.Content.ReadFromJsonAsync<UploadDocumentResponse>(JsonOptions))!;
        }

        Assert.Equal("report.pdf", upload.FileName);
        Assert.Equal(1, upload.PageCount);
        Assert.False(string.IsNullOrWhiteSpace(upload.UploadToken));

        // 4. Forged/wrong uploadToken rejected (prevents stealing another customer's documentId).
        CreatePublicJobRequest hijackReq = new(
            CounterId: null,
            IdempotencyKey: "idem-hijack",
            Items: [new(upload.DocumentId, "tampered.token", "print", "A4", "bw", "portrait", "simplex", "fit", 1, "all")]);
        HttpResponseMessage hijackRes = await client.PostAsJsonAsync($"/api/v1/public/shops/{slug}/jobs", hijackReq);
        Assert.Equal(HttpStatusCode.Forbidden, hijackRes.StatusCode);

        // 5. Valid anonymous job creation computes authoritative server quote (200 paise * 2 copies = 400 paise).
        CreatePublicJobRequest jobReq = new(
            CounterId: null,
            IdempotencyKey: "idem-cust-1",
            Items: [new(upload.DocumentId, upload.UploadToken, "print", "A4", "bw", "portrait", "simplex", "fit", 2, "all")]);
        HttpResponseMessage createRes = await client.PostAsJsonAsync($"/api/v1/public/shops/{slug}/jobs", jobReq);
        Assert.Equal(HttpStatusCode.Created, createRes.StatusCode);
        PublicJobReceiptResponse receipt = (await createRes.Content.ReadFromJsonAsync<PublicJobReceiptResponse>(JsonOptions))!;
        Assert.Equal(400, receipt.QuotedAmountPaise);
        Assert.False(string.IsNullOrWhiteSpace(receipt.StatusToken));

        // 6. Idempotent duplicate replay returns 200 OK with same JobId and NO re-issued plaintext token.
        HttpResponseMessage replayRes = await client.PostAsJsonAsync($"/api/v1/public/shops/{slug}/jobs", jobReq);
        Assert.Equal(HttpStatusCode.OK, replayRes.StatusCode);
        PublicJobReceiptResponse replayReceipt = (await replayRes.Content.ReadFromJsonAsync<PublicJobReceiptResponse>(JsonOptions))!;
        Assert.True(replayReceipt.IsDuplicate);
        Assert.Equal(receipt.JobId, replayReceipt.JobId);
        Assert.Null(replayReceipt.StatusToken);

        // 7. Job status token enforcement: missing -> 401, wrong -> 403, valid -> 200.
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync($"/api/v1/public/jobs/{receipt.JobId}")).StatusCode);

        using (HttpRequestMessage wrongTokenReq = new(HttpMethod.Get, $"/api/v1/public/jobs/{receipt.JobId}"))
        {
            wrongTokenReq.Headers.Add("X-Job-Token", "wrong-token");
            Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(wrongTokenReq)).StatusCode);
        }

        // 8. Tampered quote acceptance -> 409 Conflict (quote_stale).
        using (HttpRequestMessage tamperAccept = new(HttpMethod.Post, $"/api/v1/public/jobs/{receipt.JobId}/accept"))
        {
            tamperAccept.Headers.Add("X-Job-Token", receipt.StatusToken);
            tamperAccept.Content = JsonContent.Create(new AcceptJobQuoteRequest(receipt.QuoteVersion, ExpectedTotalPaise: 1));
            Assert.Equal(HttpStatusCode.Conflict, (await client.SendAsync(tamperAccept)).StatusCode);
        }

        // 9. Exact quote acceptance -> 200 OK, queued.
        using (HttpRequestMessage validAccept = new(HttpMethod.Post, $"/api/v1/public/jobs/{receipt.JobId}/accept"))
        {
            validAccept.Headers.Add("X-Job-Token", receipt.StatusToken);
            validAccept.Content = JsonContent.Create(new AcceptJobQuoteRequest(receipt.QuoteVersion, receipt.QuotedAmountPaise));
            Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(validAccept)).StatusCode);
        }

        // 10. Unauthenticated access to staff endpoints is rejected (401).
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/v1/staff/jobs")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/v1/staff/audit")).StatusCode);

        // 11. Pair Counter device using one-time pairing code.
        PairingAndTokenService pairing = factory.Services.GetRequiredService<PairingAndTokenService>();
        PairingCodeResponse counterCode = pairing.CreatePairingCode(new(shopId, StaffRoles.Counter));

        HttpResponseMessage pairCounterRes = await client.PostAsJsonAsync(
            "/api/v1/auth/pair",
            new PairDeviceRequest(counterCode.Code, "Counter Android 1"));
        Assert.Equal(HttpStatusCode.OK, pairCounterRes.StatusCode);
        PairDeviceResponse counterDevice = (await pairCounterRes.Content.ReadFromJsonAsync<PairDeviceResponse>(JsonOptions))!;

        // Replay of the same one-time pairing code MUST fail (401).
        HttpResponseMessage replayPair = await client.PostAsJsonAsync(
            "/api/v1/auth/pair",
            new PairDeviceRequest(counterCode.Code, "Rogue Phone"));
        Assert.Equal(HttpStatusCode.Unauthorized, replayPair.StatusCode);

        // 12. Counter role can list, dispatch (-> awaiting_operator_confirmation), and confirm completion.
        using HttpClient counterClient = factory.CreateClient();
        counterClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", counterDevice.AccessToken);

        List<StaffJobSummaryDto>? jobs = await counterClient.GetFromJsonAsync<List<StaffJobSummaryDto>>("/api/v1/staff/jobs", JsonOptions);
        Assert.NotNull(jobs);
        Assert.Single(jobs);
        Assert.Equal("queued", jobs[0].Status);

        HttpResponseMessage dispatchRes = await counterClient.PostAsJsonAsync("/api/v1/staff/jobs/dispatch", new DispatchJobRequest());
        Assert.Equal(HttpStatusCode.OK, dispatchRes.StatusCode);
        Assert.Equal(1, fakePrinter.SubmitCalls);

        // Confirm physical completion.
        HttpResponseMessage completeRes = await counterClient.PostAsJsonAsync(
            $"/api/v1/staff/jobs/{receipt.JobId}/complete",
            new CompleteJobRequest("Printed cleanly and handed over."));
        Assert.Equal(HttpStatusCode.OK, completeRes.StatusCode);

        // Verify customer sees completed status with scoped token.
        using (HttpRequestMessage statusReq = new(HttpMethod.Get, $"/api/v1/public/jobs/{receipt.JobId}"))
        {
            statusReq.Headers.Add("X-Job-Token", receipt.StatusToken);
            HttpResponseMessage statusRes = await client.SendAsync(statusReq);
            Assert.Equal(HttpStatusCode.OK, statusRes.StatusCode);
            PublicJobStatusResponse? status = await statusRes.Content.ReadFromJsonAsync<PublicJobStatusResponse>(JsonOptions);
            Assert.NotNull(status);
            Assert.Equal("completed", status.Status);
            Assert.True(status.Timeline.Count >= 6);
        }

        // 13. RBAC enforcement: Counter is FORBIDDEN (403) from admin-only endpoints.
        Assert.Equal(HttpStatusCode.Forbidden, (await counterClient.GetAsync("/api/v1/staff/audit")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await counterClient.GetAsync("/api/v1/staff/devices")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await counterClient.PostAsync("/api/v1/staff/retention/sweep", null)).StatusCode);
        Assert.Equal(
            HttpStatusCode.Forbidden,
            (await counterClient.PostAsJsonAsync(
                "/api/v1/staff/pricing/rules",
                new CreatePriceRuleRequest(shopId, "print", null, "A4", true, false, 1000, 0))).StatusCode);

        // 14. Pair Admin device, verify admin actions, then revoke Counter device.
        PairingCodeResponse adminCode = pairing.CreatePairingCode(new(shopId, StaffRoles.Admin));
        PairDeviceResponse adminDevice = (await (await client.PostAsJsonAsync(
            "/api/v1/auth/pair",
            new PairDeviceRequest(adminCode.Code, "Owner Tablet"))).Content.ReadFromJsonAsync<PairDeviceResponse>(JsonOptions))!;

        using HttpClient adminClient = factory.CreateClient();
        adminClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", adminDevice.AccessToken);

        Assert.Equal(HttpStatusCode.OK, (await adminClient.GetAsync("/api/v1/staff/audit")).StatusCode);
        HttpResponseMessage newRuleRes = await adminClient.PostAsJsonAsync(
            "/api/v1/staff/pricing/rules",
            new CreatePriceRuleRequest(shopId, "print", null, "A4", true, false, 1000, 0));
        Assert.Equal(HttpStatusCode.Created, newRuleRes.StatusCode);

        // Signed shop profile export/import (Admin only; tampered envelopes rejected).
        Assert.Equal(HttpStatusCode.Forbidden, (await counterClient.GetAsync("/api/v1/staff/shop-profile/export")).StatusCode);
        SignedShopProfileEnvelope exported = (await adminClient.GetFromJsonAsync<SignedShopProfileEnvelope>(
            "/api/v1/staff/shop-profile/export", JsonOptions))!;
        Assert.Equal("printsetu-shop-profile-v1", exported.Format);
        Assert.Equal("ECDSA-P256-SHA256", exported.Algorithm);

        SignedShopProfileEnvelope tamperedProfile = exported with
        {
            CanonicalPayloadJson = exported.CanonicalPayloadJson.Replace("Shakti Digital Prints", "Evil Prints", StringComparison.Ordinal),
        };
        Assert.Equal(
            HttpStatusCode.BadRequest,
            (await adminClient.PostAsJsonAsync("/api/v1/staff/shop-profile/import", tamperedProfile)).StatusCode);

        Assert.Equal(
            HttpStatusCode.OK,
            (await adminClient.PostAsJsonAsync("/api/v1/staff/shop-profile/import", exported)).StatusCode);

        // Remote relay status must honestly report disabled & unverified until Phase 16 external test.
        RemoteAccessStatusResponse remoteStatus = (await adminClient.GetFromJsonAsync<RemoteAccessStatusResponse>(
            "/api/v1/staff/remote/status", JsonOptions))!;
        Assert.False(remoteStatus.Enabled);
        Assert.False(remoteStatus.ExternalNetworkVerified);
        Assert.True(remoteStatus.RequiresOptionalCloud);

        // Revoke Counter device — its existing token must fail immediately (401).
        Assert.Equal(HttpStatusCode.OK, (await adminClient.PostAsync($"/api/v1/staff/devices/{counterDevice.DeviceId}/revoke", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await counterClient.GetAsync("/api/v1/staff/jobs")).StatusCode);
    }

    private WebApplicationFactory<Program> CreateFactory(IPrintProvider fakeProvider) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Testing");
            builder.UseSetting("PrintSetu:DataDirectory", _tempDir);
            builder.UseSetting("PrintSetu:PipeName", $"ps-api-{Guid.NewGuid():N}");
            builder.UseSetting("PrintSetu:DisablePipeListener", "true");
            builder.UseSetting("PrintSetu:UseConfiguredUrls", "false");
            builder.ConfigureServices(services =>
            {
                services.AddSingleton(fakeProvider);
            });
        });

    private static async Task<(string ShopId, string Slug)> SeedShopAsync(IServiceProvider services)
    {
        using IServiceScope scope = services.CreateScope();
        PrintSetuDbContext db = scope.ServiceProvider.GetRequiredService<PrintSetuDbContext>();
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        Shop shop = new()
        {
            Id = "shop-api-1",
            Slug = "shakti-prints",
            Name = "Shakti Digital Prints",
            Address = "MG Road, Bengaluru",
            CurrencyCode = "INR",
            RetentionHours = 24,
            CreatedAtMs = now,
            UpdatedAtMs = now,
        };
        ServiceDefinition svc = new()
        {
            Id = "svc-api-print",
            ShopId = shop.Id,
            Code = "print",
            Name = "Document Printing",
            IsActive = true,
        };
        PriceRule bwRule = new()
        {
            Id = "pr-api-bw",
            ShopId = shop.Id,
            ServiceId = svc.Id,
            PaperSize = "A4",
            IsColour = false,
            IsDuplex = false,
            UnitPricePaise = 200,
            MinChargePaise = 0,
            CurrencyCode = "INR",
            RuleVersion = 1,
            EffectiveFromMs = now - 10_000,
            IsActive = true,
        };

        db.Shops.Add(shop);
        db.Services.Add(svc);
        db.PriceRules.Add(bwRule);
        await db.SaveChangesAsync();
        return (shop.Id, shop.Slug);
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    private sealed class FakePrintProvider : IPrintProvider
    {
        private static readonly PrinterInfo BwPrinter = new(
            "BW-LAB", "Office B&W", "PCL6", "USB001",
            IsColourCapable: false, SupportsDuplex: false, ["A4"],
            PrinterAvailability.Online, "Ready", "unavailable", 0, true);

        public int SubmitCalls { get; private set; }

        public Task<IReadOnlyList<PrinterInfo>> DiscoverPrintersAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<PrinterInfo>>([BwPrinter]);

        public Task<PrinterInfo?> GetPrinterStatusAsync(string systemPrinterName, CancellationToken cancellationToken = default) =>
            Task.FromResult<PrinterInfo?>(BwPrinter);

        public Task<SpoolerDispatchResult> SubmitJobAsync(PrinterInfo targetPrinter, PrintJobRequest request, CancellationToken cancellationToken = default)
        {
            SubmitCalls++;
            return Task.FromResult(SpoolerDispatchResult.Accepted(101, "Accepted by test spooler"));
        }

        public Task<SpoolerDispatchResult> PrintTestPageAsync(PrinterInfo targetPrinter, string shopName, CancellationToken cancellationToken = default) =>
            Task.FromResult(SpoolerDispatchResult.Accepted(102, "Test page spooled"));

        public Task<bool> TryCancelSpoolerJobAsync(string systemPrinterName, int spoolerJobId, CancellationToken cancellationToken = default) =>
            Task.FromResult(true);
    }
}
