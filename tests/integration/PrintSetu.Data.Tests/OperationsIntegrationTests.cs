using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Core;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;
using PrintSetu.Data.Operations;

namespace PrintSetu.Data.Tests;

public sealed class OperationsIntegrationTests : IDisposable
{
    private readonly string _tempDir;
    private readonly string _dbPath;

    public OperationsIntegrationTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-ops-tests-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
        _dbPath = Path.Combine(_tempDir, "printsetu.db");
    }

    [Fact]
    public void UpiQrPayloadBuilder_UsesIntegerPaiseAndRejectsBadVpa()
    {
        var (ok, uri, _) = UpiQrPayloadBuilder.Build("shakti@upi", "Shakti Prints", 2550, "PS-101", "Order 101");
        Assert.True(ok);
        Assert.Contains("pa=shakti%40upi", uri!, StringComparison.Ordinal);
        Assert.Contains("am=25.50", uri!, StringComparison.Ordinal);
        Assert.Contains("cu=INR", uri!, StringComparison.Ordinal);

        Assert.False(UpiQrPayloadBuilder.Build("not-a-vpa", "Shop", 100, "R1", "n").Ok);
        Assert.False(UpiQrPayloadBuilder.Build("shop@upi", "Shop", 0, "R1", "n").Ok);
    }

    [Fact]
    public async Task BillingLoyaltyAndReports_EnforceIdempotencyEligibilityTokenReplayAndTotals()
    {
        DateTimeOffset now = new(2026, 12, 25, 10, 0, 0, TimeSpan.Zero);
        long nowMs = now.ToUnixTimeMilliseconds();
        FixedClock clock = new(now);

        await using PrintSetuDbContext db = CreateDbContext(_dbPath);
        await db.Database.MigrateAsync();
        AuditLogger audit = new(db, clock);
        BillingService billing = new(db, audit, clock);
        LoyaltyService loyalty = new(db, audit, clock);
        ReportsService reports = new(db);

        db.Shops.Add(new Shop { Id = "s1", Slug = "ops", Name = "Ops Shop", CurrencyCode = "INR", CreatedAtMs = nowMs, UpdatedAtMs = nowMs });
        db.PrintJobs.AddRange(
            new PrintJob
            {
                Id = "j-done",
                ShopId = "s1",
                JobNumber = "PS-1",
                ClientScope = "c",
                IdempotencyKey = "k1",
                Status = JobStatuses.Completed,
                QuotedAmountPaise = 1000,
                CurrencyCode = "INR",
                PaymentStatus = "unpaid",
                CreatedAtMs = nowMs,
                UpdatedAtMs = nowMs,
            },
            new PrintJob
            {
                Id = "j-queued",
                ShopId = "s1",
                JobNumber = "PS-2",
                ClientScope = "c",
                IdempotencyKey = "k2",
                Status = JobStatuses.Queued,
                QuotedAmountPaise = 500,
                CurrencyCode = "INR",
                PaymentStatus = "unpaid",
                CreatedAtMs = nowMs,
                UpdatedAtMs = nowMs,
            });
        await db.SaveChangesAsync();

        LoyaltyAccount account = await loyalty.GetOrCreateOptInAccountAsync("s1", "anon-handle-1");

        // Unpaid completed job CANNOT earn loyalty points.
        var unpaidAward = await loyalty.AwardForCompletedPaidJobAsync("s1", account.Id, "j-done", 10, "aw-1", "staff-1");
        Assert.False(unpaidAward.Ok);
        Assert.Equal("job_not_eligible", unpaidAward.ErrorCode);

        // Record cash payment + idempotent replay returns same record without double counting.
        var pay1 = await billing.RecordPaymentAsync("s1", "j-done", "cash", "CASH-1", 1000, "pay-k1", "staff-1");
        var payReplay = await billing.RecordPaymentAsync("s1", "j-done", "cash", "CASH-1", 1000, "pay-k1", "staff-1");
        Assert.True(pay1.Ok && !pay1.IsDuplicate);
        Assert.True(payReplay.Ok && payReplay.IsDuplicate);
        Assert.Equal(pay1.Data!.Id, payReplay.Data!.Id);
        Assert.Equal("paid", (await db.PrintJobs.SingleAsync(j => j.Id == "j-done")).PaymentStatus);

        // Now completed AND paid job earns points (replay-safe).
        var award = await loyalty.AwardForCompletedPaidJobAsync("s1", account.Id, "j-done", 20, "aw-1", "staff-1");
        var awardReplay = await loyalty.AwardForCompletedPaidJobAsync("s1", account.Id, "j-done", 20, "aw-1", "staff-1");
        Assert.True(award.Ok && !award.IsDuplicate);
        Assert.True(awardReplay.Ok && awardReplay.IsDuplicate);
        Assert.Equal(20, (await db.LoyaltyAccounts.SingleAsync(a => a.Id == account.Id)).PointsBalance);

        // Queued job CANNOT earn loyalty points.
        Assert.False((await loyalty.AwardForCompletedPaidJobAsync("s1", account.Id, "j-queued", 5, "aw-2", "staff-1")).Ok);

        // Single-use reward token: redeem succeeds once, replay rejected!
        var (issued, plaintext, _, _) = await loyalty.IssueOneTimeRewardTokenAsync("s1", account.Id, ttlHours: 24);
        Assert.True(issued && !string.IsNullOrWhiteSpace(plaintext));
        var redeem1 = await loyalty.RedeemRewardTokenAsync("s1", account.Id, plaintext!, "j-queued", 10, "staff-1");
        var redeemReplay = await loyalty.RedeemRewardTokenAsync("s1", account.Id, plaintext!, "j-queued", 10, "staff-1");
        Assert.True(redeem1.Ok);
        Assert.False(redeemReplay.Ok);
        Assert.Equal("invalid_or_replayed_token", redeemReplay.ErrorCode);
        Assert.Equal(10, (await db.LoyaltyAccounts.SingleAsync(a => a.Id == account.Id)).PointsBalance);

        // Over-refund rejected; valid partial refund succeeds.
        Assert.False((await billing.RecordRefundAsync("s1", pay1.Data.Id, 1500, "too much", "ref-bad", "admin-1")).Ok);
        var refund = await billing.RecordRefundAsync("s1", pay1.Data.Id, 200, "2 pages misprint", "ref-1", "admin-1");
        Assert.True(refund.Ok);
        Assert.Equal("partial", (await db.PrintJobs.SingleAsync(j => j.Id == "j-done")).PaymentStatus);

        // Daily SQLite report aggregates accurately in integer paise.
        DailyOperationsReport report = await reports.BuildDailySummaryAsync("s1", new DateOnly(2026, 12, 25));
        Assert.Equal(2, report.TotalOrders);
        Assert.Equal(1, report.OrdersByStatus[JobStatuses.Completed]);
        Assert.Equal(1, report.OrdersByStatus[JobStatuses.Queued]);
        Assert.Equal(1000, report.GrossCollectedPaise);
        Assert.Equal(200, report.TotalRefundedPaise);
        Assert.Equal(800, report.NetCollectedPaise);
        Assert.Equal(1000, report.CollectedByMethodPaise["cash"]);
        Assert.Equal(0, report.PendingCloudOutboxCount);
    }

    private static PrintSetuDbContext CreateDbContext(string dbPath)
    {
        DbContextOptionsBuilder<PrintSetuDbContext> builder = new();
        builder.UseSqlite($"Data Source={dbPath}").AddInterceptors(new SqlitePragmaInterceptor());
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

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
