using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.Data;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Jobs;
using PrintSetu.Data.Storage;
using PrintSetu.LocalService.Security;
using PrintSetu.Printing;

namespace PrintSetu.LocalService.Endpoints;

public static class PrintSetuApiEndpoints
{
    public const string PairingRatePolicy = "pairing";
    public const string PublicWriteRatePolicy = "public_write";
    public const string JobTokenHeader = "X-Job-Token";

    public static WebApplication MapPrintSetuApiV1(this WebApplication app)
    {
        RouteGroupBuilder v1 = app.MapGroup("/api/v1");

        // -------- Auth / Device Pairing --------
        v1.MapPost("/auth/pair", async (
            PairDeviceRequest request,
            PrintSetuDbContext db,
            AuditLogger audit,
            PairingAndTokenService pairing,
            CancellationToken ct) =>
        {
            var (ok, response, error) = await pairing.RedeemPairingCodeAsync(db, audit, request, ct);
            return ok && response is not null
                ? Results.Ok(response)
                : Results.Json(error, statusCode: StatusCodes.Status401Unauthorized);
        }).RequireRateLimiting(PairingRatePolicy);

        // -------- Public Anonymous Customer Endpoints (No login/registration required) --------
        RouteGroupBuilder pub = v1.MapGroup("/public");

        pub.MapGet("/shops/{slug}", async (string slug, PrintSetuDbContext db, CancellationToken ct) =>
        {
            Shop? shop = await db.Shops.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Slug == slug && s.IsActive, ct);
            if (shop is null)
            {
                return Results.NotFound(new ApiError("shop_not_found", "Shop was not found."));
            }

            List<PublicCounterDto> counters = await db.Counters.AsNoTracking()
                .Where(c => c.ShopId == shop.Id && c.IsActive)
                .OrderBy(c => c.Code)
                .Select(c => new PublicCounterDto(c.Id, c.Code, c.Name))
                .ToListAsync(ct);

            List<PublicServiceDto> services = await db.Services.AsNoTracking()
                .Where(s => s.ShopId == shop.Id && s.IsActive)
                .OrderBy(s => s.SortOrder)
                .Select(s => new PublicServiceDto(s.Id, s.Code, s.Name, s.Description))
                .ToListAsync(ct);

            List<PublicPriceRuleDto> priceRules = await db.PriceRules.AsNoTracking()
                .Include(r => r.Service)
                .Where(r => r.ShopId == shop.Id && r.IsActive)
                .Select(r => new PublicPriceRuleDto(
                    r.Id, r.Service.Code, r.CounterId, r.PaperSize,
                    r.IsColour, r.IsDuplex, r.UnitPricePaise, r.MinChargePaise,
                    r.CurrencyCode, r.RuleVersion))
                .ToListAsync(ct);

            List<PublicTaxRuleDto> taxRules = await db.TaxRules.AsNoTracking()
                .Where(t => t.ShopId == shop.Id && t.IsActive)
                .Select(t => new PublicTaxRuleDto(t.Id, t.Name, t.RateBasisPoints, t.IsInclusive))
                .ToListAsync(ct);

            return Results.Ok(new PublicShopResponse(
                shop.Id, shop.Slug, shop.Name, shop.Address, shop.Phone,
                shop.WhatsApp, shop.OpeningHoursJson, shop.SupportInfo,
                shop.CurrencyCode, counters, services, priceRules, taxRules));
        });

        pub.MapPost("/shops/{slug}/uploads", async (
            string slug,
            IFormFile? file,
            PrintSetuDbContext db,
            DocumentVault vault,
            LocalServiceState state,
            PairingAndTokenService tokens,
            TimeProvider timeProvider,
            CancellationToken ct) =>
        {
            if (file is null || file.Length == 0)
            {
                return Results.BadRequest(new ApiError("empty_file", "A non-empty file upload is required."));
            }

            Shop? shop = await db.Shops.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Slug == slug && s.IsActive, ct);
            if (shop is null)
            {
                return Results.NotFound(new ApiError("shop_not_found", "Shop was not found."));
            }

            long maxBytes = state.CurrentSettings.MaxUploadBytes;
            if (file.Length > maxBytes)
            {
                return Results.Json(
                    new ApiError("file_too_large", $"File exceeds maximum allowed size of {maxBytes} bytes."),
                    statusCode: StatusCodes.Status413PayloadTooLarge);
            }

            StoredDocumentResult stored;
            try
            {
                await using Stream stream = file.OpenReadStream();
                stored = await vault.StoreAsync(stream, file.FileName, maxBytes, ct);
            }
            catch (DocumentValidationException ex)
            {
                int code = ex.Code == "file_too_large"
                    ? StatusCodes.Status413PayloadTooLarge
                    : StatusCodes.Status400BadRequest;
                return Results.Json(new ApiError(ex.Code, ex.Message), statusCode: code);
            }

            DocumentInspectionResult inspection;
            await using (Stream savedStream = vault.OpenRead(stored.StorageKey))
            {
                inspection = DocumentInspector.Inspect(savedStream, stored.ContentType);
            }

            if (!inspection.IsValid)
            {
                vault.DeleteIfExists(stored.StorageKey);
                return Results.BadRequest(new ApiError(
                    inspection.ErrorCode ?? "invalid_document",
                    inspection.ErrorMessage ?? "Uploaded document failed inspection."));
            }

            long nowMs = timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
            string docId = Guid.NewGuid().ToString("N");
            JobDocument doc = new()
            {
                Id = docId,
                ShopId = shop.Id,
                StorageKey = stored.StorageKey,
                OriginalFileName = stored.SanitizedFileName,
                ContentType = stored.ContentType,
                SizeBytes = stored.SizeBytes,
                Sha256Hex = stored.Sha256Hex,
                PageCount = inspection.PageCount,
                CreatedAtMs = nowMs,
            };

            db.JobDocuments.Add(doc);
            await db.SaveChangesAsync(ct);

            var (uploadToken, expiresAtMs) = tokens.IssueUploadToken(shop.Id, doc.Id);
            return Results.Created(
                $"/api/v1/public/shops/{shop.Slug}/uploads/{doc.Id}",
                new UploadDocumentResponse(
                    doc.Id, doc.OriginalFileName, doc.ContentType,
                    doc.SizeBytes, inspection.PageCount, uploadToken, expiresAtMs));
        })
        .DisableAntiforgery()
        .RequireRateLimiting(PublicWriteRatePolicy);

        pub.MapPost("/shops/{slug}/jobs", async (
            string slug,
            CreatePublicJobRequest request,
            PrintSetuDbContext db,
            JobEngine jobEngine,
            PairingAndTokenService tokens,
            CancellationToken ct) =>
        {
            if (request.Items is null || request.Items.Count == 0)
            {
                return Results.BadRequest(new ApiError("no_items", "At least one print item is required."));
            }

            Shop? shop = await db.Shops.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Slug == slug && s.IsActive, ct);
            if (shop is null)
            {
                return Results.NotFound(new ApiError("shop_not_found", "Shop was not found."));
            }

            // Enforce upload ownership: every documentId must carry a valid HMAC uploadToken bound to (shopId, documentId).
            foreach (CreatePublicJobItemDto item in request.Items)
            {
                if (!tokens.ValidateUploadToken(item.UploadToken, shop.Id, item.DocumentId))
                {
                    return Results.Json(
                        new ApiError("invalid_upload_token", "Upload token is missing, invalid, expired, or does not match the document."),
                        statusCode: StatusCodes.Status403Forbidden);
                }
            }

            string clientScope = $"qr:{shop.Id}";
            List<SubmitJobItemRequest> items = request.Items
                .Select(i => new SubmitJobItemRequest(
                    i.DocumentId, i.ServiceCode, i.PaperSize, i.ColorMode,
                    i.Orientation, i.DuplexMode, i.ScalingMode, i.Copies, i.PageRange))
                .ToList();

            JobCreationResult created = await jobEngine.CreateOrGetQuotedJobAsync(new CreateQuotedJobRequest(
                ShopId: shop.Id,
                CounterId: request.CounterId,
                ClientScope: clientScope,
                IdempotencyKey: request.IdempotencyKey,
                SourceChannel: "qr_lan",
                Items: items,
                ActorType: "customer",
                ActorId: "anonymous"), ct);

            if (!created.Ok || created.Job is null)
            {
                return Results.BadRequest(new ApiError(
                    created.ErrorCode ?? "job_creation_failed",
                    created.ErrorMessage ?? "Job could not be created."));
            }

            PublicJobReceiptResponse receipt = new(
                JobId: created.Job.Id,
                JobNumber: created.Job.JobNumber,
                IsDuplicate: created.IsDuplicate,
                Status: created.Job.Status,
                QuoteVersion: created.Job.QuoteVersion,
                QuotedAmountPaise: created.Job.QuotedAmountPaise,
                CurrencyCode: created.Job.CurrencyCode,
                PricingBreakdownJson: created.Job.PricingSnapshotJson,
                StatusToken: created.PlaintextAccessToken,
                StatusTokenExpiresAtMs: created.IsDuplicate ? null : created.Job.AccessTokenExpiresAtMs);

            return created.IsDuplicate
                ? Results.Ok(receipt)
                : Results.Created($"/api/v1/public/jobs/{created.Job.Id}", receipt);
        }).RequireRateLimiting(PublicWriteRatePolicy);

        pub.MapPost("/jobs/{jobId}/accept", async (
            string jobId,
            AcceptJobQuoteRequest request,
            HttpContext http,
            PrintSetuDbContext db,
            JobEngine jobEngine,
            TimeProvider timeProvider,
            CancellationToken ct) =>
        {
            IResult? authErr = await ValidateJobTokenAsync(http, db, jobId, timeProvider, ct);
            if (authErr is not null)
            {
                return authErr;
            }

            JobActionResult result = await jobEngine.AcceptQuoteAndQueueAsync(
                jobId,
                request.ExpectedQuoteVersion,
                request.ExpectedTotalPaise,
                actorType: "customer",
                actorId: "anonymous",
                ct);

            if (!result.Ok || result.Job is null)
            {
                int status = result.ErrorCode is "quote_stale" or "quote_expired" or "invalid_state"
                    ? StatusCodes.Status409Conflict
                    : StatusCodes.Status400BadRequest;
                return Results.Json(new ApiError(result.ErrorCode ?? "accept_failed", result.ErrorMessage ?? "Failed."), statusCode: status);
            }

            return Results.Ok(new { jobId = result.Job.Id, jobNumber = result.Job.JobNumber, status = result.Job.Status });
        }).RequireRateLimiting(PublicWriteRatePolicy);

        pub.MapGet("/jobs/{jobId}", async (
            string jobId,
            HttpContext http,
            PrintSetuDbContext db,
            TimeProvider timeProvider,
            CancellationToken ct) =>
        {
            IResult? authErr = await ValidateJobTokenAsync(http, db, jobId, timeProvider, ct);
            if (authErr is not null)
            {
                return authErr;
            }

            PrintJob? job = await db.PrintJobs.AsNoTracking()
                .Include(j => j.Items).ThenInclude(i => i.Document)
                .Include(j => j.StateEvents)
                .FirstOrDefaultAsync(j => j.Id == jobId, ct);

            if (job is null)
            {
                return Results.NotFound(new ApiError("job_not_found", "Job was not found."));
            }

            PublicJobStatusResponse response = new(
                JobId: job.Id,
                JobNumber: job.JobNumber,
                Status: job.Status,
                QuotedAmountPaise: job.QuotedAmountPaise,
                CurrencyCode: job.CurrencyCode,
                QuoteVersion: job.QuoteVersion,
                PaymentStatus: job.PaymentStatus,
                CreatedAtMs: job.CreatedAtMs,
                UpdatedAtMs: job.UpdatedAtMs,
                CompletedAtMs: job.CompletedAtMs,
                Items: job.Items.Select(i => new JobItemSummaryDto(
                    i.Document.OriginalFileName, i.Document.ContentType,
                    i.Copies, i.PageRange, i.ColorMode, i.PaperSize,
                    i.Orientation, i.DuplexMode, i.ScalingMode, i.PageCount, i.LineAmountPaise)).ToList(),
                Timeline: job.StateEvents.OrderBy(e => e.OccurredAtMs).ThenBy(e => e.Id)
                    .Select(e => new JobStatusTimelineItemDto(e.FromStatus, e.ToStatus, e.Reason, e.OccurredAtMs)).ToList());

            return Results.Ok(response);
        });

        // -------- Authenticated Staff Endpoints (Counter / Admin / ReadOnly RBAC) --------
        RouteGroupBuilder staff = v1.MapGroup("/staff");

        staff.MapGet("/printers", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, IPrintProvider printerProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            IReadOnlyList<PrinterInfo> printers = VirtualPrinterFilter.FilterPhysicalPrinters(
                await printerProvider.DiscoverPrintersAsync(ct));
            return Results.Ok(printers);
        });

        staff.MapPost("/printers/{printerName}/test-page", async (
            string printerName, HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth,
            IPrintProvider printerProvider, LocalServiceState state, AuditLogger audit, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            PrinterInfo? printer = await printerProvider.GetPrinterStatusAsync(printerName, ct);
            if (printer is null)
            {
                return Results.NotFound(new ApiError("printer_not_found", $"Printer '{printerName}' was not found."));
            }

            SpoolerDispatchResult result = await printerProvider.PrintTestPageAsync(printer, state.CurrentSettings.ShopName, ct);
            await audit.WriteAsync(device.ShopId, "device", device.DeviceId, "test_page_submitted", "printer", printer.SystemName,
                new Dictionary<string, object?> { ["status"] = result.Status.ToString(), ["spoolerJobId"] = result.SpoolerJobId }, ct);
            return Results.Ok(result);
        });

        staff.MapGet("/jobs", async (
            string? status, HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            IQueryable<PrintJob> query = db.PrintJobs.AsNoTracking().Where(j => j.ShopId == device.ShopId);
            if (!string.IsNullOrWhiteSpace(status))
            {
                query = query.Where(j => j.Status == status.Trim());
            }

            List<StaffJobSummaryDto> jobs = await query
                .OrderByDescending(j => j.CreatedAtMs)
                .Take(200)
                .Select(j => new StaffJobSummaryDto(
                    j.Id, j.JobNumber, j.Status, j.SourceChannel, j.CounterId,
                    j.IsHoldEnabled, j.QuotedAmountPaise, j.CurrencyCode,
                    j.PaymentStatus, j.CreatedAtMs, j.UpdatedAtMs))
                .ToListAsync(ct);

            return Results.Ok(jobs);
        });

        staff.MapPost("/jobs/dispatch", async (
            DispatchJobRequest? request, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, JobEngine jobEngine, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            DispatchResult result = await jobEngine.DispatchNextQueuedJobAsync(
                request?.ExplicitPrinterName, actorId: $"device:{device.DeviceId}", ct);

            if (!result.Attempted && result.ErrorCode == "no_compatible_printer")
            {
                return Results.Json(new ApiError(result.ErrorCode, result.ErrorMessage ?? "No compatible printer."), statusCode: StatusCodes.Status409Conflict);
            }

            return Results.Ok(new
            {
                attempted = result.Attempted,
                jobId = result.Job?.Id,
                jobNumber = result.Job?.JobNumber,
                status = result.Job?.Status,
                printer = result.Printer?.SystemName,
                spoolerStatus = result.SpoolerResult?.Status.ToString(),
                message = result.ErrorMessage,
            });
        });

        staff.MapPost("/jobs/{jobId}/complete", async (
            string jobId, CompleteJobRequest? request, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, JobEngine jobEngine, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            JobActionResult res = await jobEngine.ConfirmPhysicalCompletionAsync(
                jobId, "device", device.DeviceId, request?.Note ?? "Physical output verified by operator.", ct);
            return res.Ok && res.Job is not null
                ? Results.Ok(new { jobId = res.Job.Id, status = res.Job.Status, completedAtMs = res.Job.CompletedAtMs })
                : Results.Json(new ApiError(res.ErrorCode ?? "complete_failed", res.ErrorMessage ?? "Failed."), statusCode: StatusCodes.Status409Conflict);
        });

        staff.MapPost("/jobs/{jobId}/cancel", async (
            string jobId, CancelJobRequest request, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, JobEngine jobEngine, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter);
            if (err is not null || device is null)
            {
                return err!;
            }

            JobActionResult res = await jobEngine.CancelJobAsync(jobId, "device", device.DeviceId, request.Reason, ct);
            return res.Ok && res.Job is not null
                ? Results.Ok(new { jobId = res.Job.Id, status = res.Job.Status })
                : Results.Json(new ApiError(res.ErrorCode ?? "cancel_failed", res.ErrorMessage ?? "Failed."), statusCode: StatusCodes.Status409Conflict);
        });

        // -------- Admin-Only Endpoints --------
        staff.MapGet("/audit", async (
            int? take, HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, AuditLogger audit, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            return Results.Ok(await audit.ListRecentAsync(device.ShopId, take ?? 100, ct));
        });

        staff.MapGet("/devices", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            List<PairedDeviceSummaryDto> devices = await db.DevicePairings.AsNoTracking()
                .Where(d => d.ShopId == device.ShopId)
                .OrderByDescending(d => d.PairedAtMs)
                .Select(d => new PairedDeviceSummaryDto(
                    d.Id, d.ShopId, d.CounterId, d.DeviceName, d.RoleCode,
                    d.PairedAtMs, d.ExpiresAtMs, d.RevokedAtMs))
                .ToListAsync(ct);

            return Results.Ok(devices);
        });

        staff.MapPost("/devices/{deviceId}/revoke", async (
            string deviceId, HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth,
            AuditLogger audit, TimeProvider timeProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            DevicePairing? target = await db.DevicePairings
                .FirstOrDefaultAsync(d => d.Id == deviceId && d.ShopId == device.ShopId, ct);
            if (target is null)
            {
                return Results.NotFound(new ApiError("device_not_found", "Paired device was not found."));
            }

            target.RevokedAtMs ??= timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
            audit.Add(device.ShopId, "device", device.DeviceId, "device_revoked", "device_pairing", target.Id,
                new Dictionary<string, object?> { ["deviceName"] = target.DeviceName });
            await db.SaveChangesAsync(ct);

            return Results.Ok(new { deviceId = target.Id, revokedAtMs = target.RevokedAtMs });
        });

        staff.MapPost("/retention/sweep", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, RetentionService retention, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            RetentionSweepResult result = await retention.PurgeExpiredDocumentsAsync(ct);
            return Results.Ok(result);
        });

        staff.MapGet("/pricing", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            List<PublicPriceRuleDto> rules = await db.PriceRules.AsNoTracking()
                .Include(r => r.Service)
                .Where(r => r.ShopId == device.ShopId && r.IsActive)
                .Select(r => new PublicPriceRuleDto(
                    r.Id, r.Service.Code, r.CounterId, r.PaperSize,
                    r.IsColour, r.IsDuplex, r.UnitPricePaise, r.MinChargePaise,
                    r.CurrencyCode, r.RuleVersion))
                .ToListAsync(ct);

            return Results.Ok(rules);
        });

        staff.MapPost("/pricing/rules", async (
            CreatePriceRuleRequest request, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, AuditLogger audit, TimeProvider timeProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            if (request.UnitPricePaise < 0 || request.MinChargePaise < 0)
            {
                return Results.BadRequest(new ApiError("invalid_price", "Prices cannot be negative."));
            }

            if (!string.Equals(request.ShopId, device.ShopId, StringComparison.Ordinal))
            {
                return Results.Json(new ApiError("forbidden_shop", "Cannot modify pricing rules for another shop."), statusCode: StatusCodes.Status403Forbidden);
            }

            ServiceDefinition? service = await db.Services
                .FirstOrDefaultAsync(s => s.ShopId == device.ShopId && s.Code == request.ServiceCode, ct);
            if (service is null)
            {
                return Results.BadRequest(new ApiError("service_not_found", $"Service '{request.ServiceCode}' was not found."));
            }

            int maxVersion = await db.PriceRules
                .Where(r => r.ShopId == device.ShopId && r.ServiceId == service.Id)
                .Select(r => (int?)r.RuleVersion)
                .MaxAsync(ct) ?? 0;

            PriceRule rule = new()
            {
                Id = Guid.NewGuid().ToString("N"),
                ShopId = device.ShopId,
                ServiceId = service.Id,
                CounterId = request.CounterId,
                PaperSize = request.PaperSize.Trim().ToUpperInvariant(),
                IsColour = request.IsColour,
                IsDuplex = request.IsDuplex,
                UnitPricePaise = request.UnitPricePaise,
                MinChargePaise = request.MinChargePaise,
                CurrencyCode = request.CurrencyCode.Trim().ToUpperInvariant(),
                RuleVersion = maxVersion + 1,
                EffectiveFromMs = timeProvider.GetUtcNow().ToUnixTimeMilliseconds(),
                IsActive = true,
            };

            db.PriceRules.Add(rule);
            audit.Add(device.ShopId, "device", device.DeviceId, "price_rule_created", "price_rule", rule.Id, new Dictionary<string, object?>
            {
                ["serviceCode"] = service.Code,
                ["paperSize"] = rule.PaperSize,
                ["isColour"] = rule.IsColour,
                ["isDuplex"] = rule.IsDuplex,
                ["unitPricePaise"] = rule.UnitPricePaise,
                ["ruleVersion"] = rule.RuleVersion,
            });
            await db.SaveChangesAsync(ct);

            return Results.Created($"/api/v1/staff/pricing/rules/{rule.Id}", new PublicPriceRuleDto(
                rule.Id, service.Code, rule.CounterId, rule.PaperSize,
                rule.IsColour, rule.IsDuplex, rule.UnitPricePaise, rule.MinChargePaise,
                rule.CurrencyCode, rule.RuleVersion));
        });

        staff.MapGet("/shop-profile/export", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth,
            ShopProfileSignatureService signer, TimeProvider timeProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            Shop? shop = await db.Shops.AsNoTracking().FirstOrDefaultAsync(s => s.Id == device.ShopId, ct);
            if (shop is null)
            {
                return Results.NotFound(new ApiError("shop_not_found", "Shop was not found."));
            }

            ShopProfilePayload payload = new(
                shop.Slug, shop.Name, shop.Address, shop.Phone, shop.WhatsApp,
                shop.OpeningHoursJson, shop.SupportInfo, shop.CurrencyCode,
                timeProvider.GetUtcNow().ToUnixTimeMilliseconds());

            SignedShopProfileEnvelope envelope = signer.Sign(payload);
            return Results.Ok(envelope);
        });

        staff.MapPost("/shop-profile/import", async (
            SignedShopProfileEnvelope envelope, HttpContext http, PrintSetuDbContext db,
            PairingAndTokenService auth, AuditLogger audit, TimeProvider timeProvider, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin);
            if (err is not null || device is null)
            {
                return err!;
            }

            var (isValid, payload, errCode, errMsg) = ShopProfileSignatureService.Verify(envelope);
            if (!isValid || payload is null)
            {
                return Results.BadRequest(new ApiError(errCode ?? "invalid_signature", errMsg ?? "Invalid signed shop profile."));
            }

            Shop? shop = await db.Shops.FirstOrDefaultAsync(s => s.Id == device.ShopId, ct);
            if (shop is null)
            {
                return Results.NotFound(new ApiError("shop_not_found", "Shop was not found."));
            }

            shop.Name = payload.Name.Trim();
            shop.Address = payload.Address.Trim();
            shop.Phone = payload.Phone.Trim();
            shop.WhatsApp = payload.WhatsApp.Trim();
            shop.OpeningHoursJson = string.IsNullOrWhiteSpace(payload.OpeningHoursJson) ? "{}" : payload.OpeningHoursJson;
            shop.SupportInfo = payload.SupportInfo.Trim();
            shop.UpdatedAtMs = timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

            audit.Add(shop.Id, "device", device.DeviceId, "shop_profile_imported", "shop", shop.Id, new Dictionary<string, object?>
            {
                ["keyId"] = envelope.KeyId,
                ["name"] = shop.Name,
            });
            await db.SaveChangesAsync(ct);

            return Results.Ok(new { shopId = shop.Id, name = shop.Name, keyId = envelope.KeyId, updatedAtMs = shop.UpdatedAtMs });
        });

        staff.MapGet("/remote/status", async (
            HttpContext http, PrintSetuDbContext db, PairingAndTokenService auth,
            PrintSetu.LocalService.Remote.IRemoteRelayClient relay, CancellationToken ct) =>
        {
            var (device, err) = await RequireStaffAsync(http, db, auth, ct, StaffRoles.Admin, StaffRoles.Counter, StaffRoles.ReadOnly);
            if (err is not null || device is null)
            {
                return err!;
            }

            return Results.Ok(relay.GetStatus());
        });

        return app;
    }

    private static async Task<IResult?> ValidateJobTokenAsync(
        HttpContext http,
        PrintSetuDbContext db,
        string jobId,
        TimeProvider timeProvider,
        CancellationToken ct)
    {
        if (!http.Request.Headers.TryGetValue(JobTokenHeader, out var values) ||
            string.IsNullOrWhiteSpace(values.ToString()))
        {
            return Results.Json(new ApiError("missing_job_token", "X-Job-Token header is required."), statusCode: StatusCodes.Status401Unauthorized);
        }

        var jobAuth = await db.PrintJobs.AsNoTracking()
            .Where(j => j.Id == jobId)
            .Select(j => new { j.AccessTokenHash, j.AccessTokenExpiresAtMs })
            .FirstOrDefaultAsync(ct);

        if (jobAuth is null)
        {
            return Results.NotFound(new ApiError("job_not_found", "Job was not found."));
        }

        long nowMs = timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        if (string.IsNullOrWhiteSpace(jobAuth.AccessTokenHash) ||
            !jobAuth.AccessTokenExpiresAtMs.HasValue ||
            jobAuth.AccessTokenExpiresAtMs.Value <= nowMs)
        {
            return Results.Json(new ApiError("job_token_expired", "Job status token has expired."), statusCode: StatusCodes.Status401Unauthorized);
        }

        string candidateHash = PairingAndTokenService.HashSha256Hex(values.ToString().Trim());
        if (!PairingAndTokenService.FixedTimeHexEquals(jobAuth.AccessTokenHash, candidateHash))
        {
            return Results.Json(new ApiError("invalid_job_token", "Job token is invalid for this job."), statusCode: StatusCodes.Status403Forbidden);
        }

        return null;
    }

    private static async Task<(AuthenticatedDevice? Device, IResult? Error)> RequireStaffAsync(
        HttpContext http,
        PrintSetuDbContext db,
        PairingAndTokenService auth,
        CancellationToken ct,
        params string[] allowedRoles)
    {
        string? authHeader = http.Request.Headers.Authorization.FirstOrDefault();
        if (string.IsNullOrWhiteSpace(authHeader) ||
            !authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            return (null, Results.Json(new ApiError("unauthorized", "Bearer device token is required."), statusCode: StatusCodes.Status401Unauthorized));
        }

        string rawToken = authHeader["Bearer ".Length..].Trim();
        AuthenticatedDevice? device = await auth.AuthenticateStaffTokenAsync(db, rawToken, ct);
        if (device is null)
        {
            return (null, Results.Json(new ApiError("unauthorized", "Device token is invalid, expired, or revoked."), statusCode: StatusCodes.Status401Unauthorized));
        }

        if (!allowedRoles.Any(r => string.Equals(r, device.RoleCode, StringComparison.OrdinalIgnoreCase)))
        {
            return (null, Results.Json(new ApiError("forbidden", "Device role is not authorized for this action."), statusCode: StatusCodes.Status403Forbidden));
        }

        return (device, null);
    }
}
