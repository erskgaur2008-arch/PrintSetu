using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Jobs;
using PrintSetu.Data.Storage;
using PrintSetu.Printing;

namespace PrintSetu.Data.Tests;

public sealed class JobEngineIntegrationTests : IDisposable
{
    private readonly string _tempDir;
    private readonly string _dbPath;
    private readonly string _vaultDir;

    public JobEngineIntegrationTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-job-tests-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
        _dbPath = Path.Combine(_tempDir, "data", "printsetu.db");
        _vaultDir = Path.Combine(_tempDir, "vault");
        Directory.CreateDirectory(Path.GetDirectoryName(_dbPath)!);
    }

    [Fact]
    public async Task FullLifecycle_IdempotencyStaleQuoteHashedTokenOperatorConfirmAndRetention()
    {
        MutableTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 10, 0, 0, TimeSpan.Zero));
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        DocumentVault vault = new(_vaultDir);
        AuditLogger audit = new(db, clock);
        FakePrintProvider provider = new(OnlineBwPrinter());
        JobEngine engine = new(db, vault, audit, provider, clock);

        (string shopId, string docId) = await SeedShopRulesAndPdfAsync(db, vault, clock.GetUtcNow().ToUnixTimeMilliseconds());

        // 1. Create quoted job (real PDF = 1 page A4, B&W rule = 200 paise/page * 3 copies = 600 paise).
        CreateQuotedJobRequest req = new(
            ShopId: shopId,
            CounterId: null,
            ClientScope: "qr-session-1",
            IdempotencyKey: "idem-abc",
            SourceChannel: "qr_lan",
            Items: [new SubmitJobItemRequest(docId, "print", "A4", "bw", "portrait", "simplex", "fit", Copies: 3, PageRange: "all")],
            ActorType: "customer",
            ActorId: "anon");

        JobCreationResult created = await engine.CreateOrGetQuotedJobAsync(req);
        Assert.True(created.Ok);
        Assert.False(created.IsDuplicate);
        Assert.NotNull(created.Job);
        Assert.Equal(600, created.Job!.QuotedAmountPaise);
        Assert.Equal(JobStatuses.Quoted, created.Job.Status);
        Assert.False(string.IsNullOrWhiteSpace(created.PlaintextAccessToken));

        // Token must be stored ONLY as SHA-256 hash, never plaintext.
        Assert.NotEqual(created.PlaintextAccessToken, created.Job.AccessTokenHash);
        Assert.Equal(JobEngine.HashToken(created.PlaintextAccessToken!), created.Job.AccessTokenHash);

        // 2. Duplicate submission with same idempotency key returns same job without duplicating rows.
        JobCreationResult replay = await engine.CreateOrGetQuotedJobAsync(req);
        Assert.True(replay.Ok);
        Assert.True(replay.IsDuplicate);
        Assert.Equal(created.Job.Id, replay.Job!.Id);
        Assert.Null(replay.PlaintextAccessToken);
        Assert.Equal(1, await db.PrintJobs.CountAsync());

        // 3. Tampered/stale quote price MUST be rejected.
        JobActionResult tampered = await engine.AcceptQuoteAndQueueAsync(
            created.Job.Id,
            expectedQuoteVersion: created.Job.QuoteVersion,
            expectedTotalPaise: 100, // client tampered ₹6 → ₹1!
            actorType: "customer",
            actorId: "anon");
        Assert.False(tampered.Ok);
        Assert.Equal("quote_stale", tampered.ErrorCode);

        // 4. Correct quote acceptance transitions to queued.
        JobActionResult accepted = await engine.AcceptQuoteAndQueueAsync(
            created.Job.Id,
            expectedQuoteVersion: created.Job.QuoteVersion,
            expectedTotalPaise: 600,
            actorType: "customer",
            actorId: "anon");
        Assert.True(accepted.Ok);
        Assert.Equal(JobStatuses.Queued, accepted.Job!.Status);

        // 5. Spooler acceptance MUST land in awaiting_operator_confirmation — NOT completed!
        DispatchResult dispatched = await engine.DispatchNextQueuedJobAsync();
        Assert.True(dispatched.Attempted);
        Assert.Equal(1, provider.SubmitCalls);
        Assert.Equal(JobStatuses.AwaitingOperatorConfirmation, dispatched.Job!.Status);
        Assert.Null(dispatched.Job.CompletedAtMs);

        // 6. Operator confirms physical completion -> sets CompletedAtMs + RetentionExpiresAtMs (+24h).
        JobActionResult confirmed = await engine.ConfirmPhysicalCompletionAsync(created.Job.Id, "counter", "staff-1");
        Assert.True(confirmed.Ok);
        Assert.Equal(JobStatuses.Completed, confirmed.Job!.Status);
        Assert.NotNull(confirmed.Job.CompletedAtMs);
        Assert.NotNull(confirmed.Job.RetentionExpiresAtMs);
        Assert.Equal(confirmed.Job.CompletedAtMs!.Value + (24 * 3_600_000L), confirmed.Job.RetentionExpiresAtMs!.Value);

        // 7. Full state history recorded in job_state_events.
        List<JobStateEvent> events = await db.JobStateEvents
            .Where(e => e.JobId == created.Job.Id)
            .OrderBy(e => e.Id)
            .ToListAsync();
        Assert.Equal(
            [
                JobStatuses.Quoted,
                JobStatuses.Accepted,
                JobStatuses.Queued,
                JobStatuses.Processing,
                JobStatuses.SpoolerSubmitted,
                JobStatuses.AwaitingOperatorConfirmation,
                JobStatuses.Completed,
            ],
            events.Select(e => e.ToStatus));
    }

    [Fact]
    public async Task UncertainTimeoutAndCrashRecovery_PlaceHoldAndNeverAutoRetry()
    {
        MutableTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 11, 0, 0, TimeSpan.Zero));
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        DocumentVault vault = new(_vaultDir);
        AuditLogger audit = new(db, clock);
        FakePrintProvider provider = new(OnlineBwPrinter())
        {
            NextResult = SpoolerDispatchResult.Uncertain(99, "USB write timed out mid-job"),
        };
        JobEngine engine = new(db, vault, audit, provider, clock);

        (string shopId, string docId) = await SeedShopRulesAndPdfAsync(db, vault, clock.GetUtcNow().ToUnixTimeMilliseconds());

        // Timeout after spooler start -> spooler_uncertain + hold enabled (no auto-retry).
        JobCreationResult created = await engine.CreateOrGetQuotedJobAsync(new(
            shopId, null, "c1", "idem-timeout", "qr_lan",
            [new(docId, "print", "A4", "bw", "portrait", "simplex", "fit", 1, "all")],
            "customer", "anon"));
        await engine.AcceptQuoteAndQueueAsync(created.Job!.Id, created.Job.QuoteVersion, created.Job.QuotedAmountPaise, "customer", "anon");

        DispatchResult uncertain = await engine.DispatchNextQueuedJobAsync();
        Assert.True(uncertain.Attempted);
        Assert.Equal(JobStatuses.SpoolerUncertain, uncertain.Job!.Status);
        Assert.True(uncertain.Job.IsHoldEnabled);

        // Next dispatch call must NOT re-dispatch the uncertain job!
        DispatchResult second = await engine.DispatchNextQueuedJobAsync();
        Assert.False(second.Attempted);
        Assert.Equal(1, provider.SubmitCalls);

        // Simulate crash mid-dispatch: a job left stuck in "processing" must recover to spooler_uncertain with hold=true.
        long now = clock.GetUtcNow().ToUnixTimeMilliseconds();
        db.PrintJobs.Add(new PrintJob
        {
            Id = "stuck-proc-1",
            ShopId = shopId,
            JobNumber = "PS-CRASH-1",
            ClientScope = "c2",
            IdempotencyKey = "idem-crash",
            Status = JobStatuses.Processing,
            CreatedAtMs = now,
            UpdatedAtMs = now,
        });
        await db.SaveChangesAsync();

        CrashRecoveryResult recovery = await engine.RecoverAfterRestartAsync();
        Assert.Equal(1, recovery.JobsMovedToUncertain);

        PrintJob recovered = await db.PrintJobs.SingleAsync(j => j.Id == "stuck-proc-1");
        Assert.Equal(JobStatuses.SpoolerUncertain, recovered.Status);
        Assert.True(recovered.IsHoldEnabled);
    }

    [Fact]
    public async Task PrinterUnavailable_ReturnsJobToQueueSafely_AndColourMismatchNeverDispatches()
    {
        MutableTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 12, 0, 0, TimeSpan.Zero));
        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        DocumentVault vault = new(_vaultDir);
        AuditLogger audit = new(db, clock);
        FakePrintProvider provider = new(OnlineBwPrinter())
        {
            NextResult = SpoolerDispatchResult.Unavailable("Printer momentarily offline"),
        };
        JobEngine engine = new(db, vault, audit, provider, clock);

        (string shopId, string docId) = await SeedShopRulesAndPdfAsync(db, vault, clock.GetUtcNow().ToUnixTimeMilliseconds());

        // B&W job returns cleanly to queued when printer temporarily unavailable before dispatch.
        JobCreationResult bw = await engine.CreateOrGetQuotedJobAsync(new(
            shopId, null, "c1", "idem-unavail", "qr_lan",
            [new(docId, "print", "A4", "bw", "portrait", "simplex", "fit", 1, "all")],
            "customer", "anon"));
        await engine.AcceptQuoteAndQueueAsync(bw.Job!.Id, bw.Job.QuoteVersion, bw.Job.QuotedAmountPaise, "customer", "anon");

        DispatchResult attempt = await engine.DispatchNextQueuedJobAsync();
        Assert.True(attempt.Attempted);
        Assert.Equal(JobStatuses.Queued, attempt.Job!.Status);

        // Cancel the B&W job so the next FIFO queued job is the colour job (also verifies CancelJobAsync).
        JobActionResult cancelled = await engine.CancelJobAsync(bw.Job.Id, "counter", "staff-1", "Customer switched to colour job.");
        Assert.True(cancelled.Ok);
        Assert.Equal(JobStatuses.Cancelled, cancelled.Job!.Status);

        // Explicit colour-incompatible printer prevents dispatch completely.
        JobCreationResult col = await engine.CreateOrGetQuotedJobAsync(new(
            shopId, null, "c1", "idem-col", "qr_lan",
            [new(docId, "print", "A4", "colour", "portrait", "simplex", "fit", 1, "all")],
            "customer", "anon"));
        await engine.AcceptQuoteAndQueueAsync(col.Job!.Id, col.Job.QuoteVersion, col.Job.QuotedAmountPaise, "customer", "anon");

        DispatchResult mismatch = await engine.DispatchNextQueuedJobAsync(explicitPrinterName: "BW-1");
        Assert.False(mismatch.Attempted);
        Assert.Equal("no_compatible_printer", mismatch.ErrorCode);
    }

    private static async Task<(string ShopId, string DocId)> SeedShopRulesAndPdfAsync(
        PrintSetuDbContext db,
        DocumentVault vault,
        long nowMs)
    {
        Shop shop = new() { Id = "s1", Slug = "demo", Name = "Demo Shop", CurrencyCode = "INR", RetentionHours = 24, CreatedAtMs = nowMs, UpdatedAtMs = nowMs };
        ServiceDefinition svc = new() { Id = "svc-print", ShopId = shop.Id, Code = "print", Name = "Printing" };
        PriceRule bwRule = new()
        {
            Id = "pr-bw",
            ShopId = shop.Id,
            ServiceId = svc.Id,
            PaperSize = "A4",
            IsColour = false,
            IsDuplex = false,
            UnitPricePaise = 200,
            MinChargePaise = 0,
            CurrencyCode = "INR",
            RuleVersion = 1,
            EffectiveFromMs = nowMs - 10_000,
            IsActive = true,
        };
        PriceRule colRule = new()
        {
            Id = "pr-col",
            ShopId = shop.Id,
            ServiceId = svc.Id,
            PaperSize = "A4",
            IsColour = true,
            IsDuplex = false,
            UnitPricePaise = 1000,
            MinChargePaise = 0,
            CurrencyCode = "INR",
            RuleVersion = 1,
            EffectiveFromMs = nowMs - 10_000,
            IsActive = true,
        };

        byte[] pdfBytes = TestPageGenerator.CreateTestPagePdf("Demo Shop", "BW-1", DateTimeOffset.FromUnixTimeMilliseconds(nowMs));
        using MemoryStream ms = new(pdfBytes);
        StoredDocumentResult stored = await vault.StoreAsync(ms, "sample.pdf", 1024 * 1024);

        JobDocument doc = new()
        {
            Id = "doc-1",
            ShopId = shop.Id,
            StorageKey = stored.StorageKey,
            OriginalFileName = stored.SanitizedFileName,
            ContentType = stored.ContentType,
            SizeBytes = stored.SizeBytes,
            Sha256Hex = stored.Sha256Hex,
            CreatedAtMs = nowMs,
        };

        db.Shops.Add(shop);
        db.Services.Add(svc);
        db.PriceRules.AddRange(bwRule, colRule);
        db.JobDocuments.Add(doc);
        await db.SaveChangesAsync();

        return (shop.Id, doc.Id);
    }

    private static PrinterInfo OnlineBwPrinter() =>
        new("BW-1", "Office B&W", "PCL6", "USB001", IsColourCapable: false, SupportsDuplex: false, ["A4"], PrinterAvailability.Online, "Ready", "unavailable", 0, true);

    private static PrintSetuDbContext CreateDbContext(string dbPath)
    {
        DbContextOptionsBuilder<PrintSetuDbContext> builder = new();
        builder.UseSqlite($"Data Source={dbPath}")
            .AddInterceptors(new SqlitePragmaInterceptor());
        return new PrintSetuDbContext(builder.Options);
    }

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    private sealed class FakePrintProvider(PrinterInfo printer) : IPrintProvider
    {
        public int SubmitCalls { get; private set; }

        public SpoolerDispatchResult NextResult { get; set; } = SpoolerDispatchResult.Accepted(7, "Queued in test spooler");

        public Task<IReadOnlyList<PrinterInfo>> DiscoverPrintersAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<PrinterInfo>>([printer]);

        public Task<PrinterInfo?> GetPrinterStatusAsync(string systemPrinterName, CancellationToken cancellationToken = default) =>
            Task.FromResult<PrinterInfo?>(printer);

        public Task<SpoolerDispatchResult> SubmitJobAsync(PrinterInfo targetPrinter, PrintJobRequest request, CancellationToken cancellationToken = default)
        {
            SubmitCalls++;
            return Task.FromResult(NextResult);
        }

        public Task<SpoolerDispatchResult> PrintTestPageAsync(PrinterInfo targetPrinter, string shopName, CancellationToken cancellationToken = default) =>
            Task.FromResult(NextResult);

        public Task<bool> TryCancelSpoolerJobAsync(string systemPrinterName, int spoolerJobId, CancellationToken cancellationToken = default) =>
            Task.FromResult(true);
    }

    private sealed class MutableTimeProvider(DateTimeOffset startUtc) : TimeProvider
    {
        private readonly DateTimeOffset _now = startUtc;

        public override DateTimeOffset GetUtcNow() => _now;
    }
}
