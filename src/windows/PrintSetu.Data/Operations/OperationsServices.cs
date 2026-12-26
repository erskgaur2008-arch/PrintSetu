using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;

namespace PrintSetu.Data.Operations;

public sealed record OperationResult<T>(bool Ok, bool IsDuplicate, T? Data, string? ErrorCode, string? ErrorMessage);

public static class OperationResult
{
    public static OperationResult<T> Fail<T>(string code, string message) => new(false, false, default, code, message);
}

public sealed record DailyOperationsReport(
    string ShopId,
    string DateUtc,
    int TotalOrders,
    IReadOnlyDictionary<string, int> OrdersByStatus,
    long GrossCollectedPaise,
    long TotalRefundedPaise,
    long NetCollectedPaise,
    IReadOnlyDictionary<string, long> CollectedByMethodPaise,
    int PendingCloudOutboxCount);

/// <summary>
/// Server-authoritative cash/UPI payment &amp; refund ledger with strict idempotency.
/// Never trusts browser-supplied "paid" flags.
/// </summary>
public sealed class BillingService(PrintSetuDbContext db, AuditLogger audit, TimeProvider? timeProvider = null)
{
    private readonly PrintSetuDbContext _db = db;
    private readonly AuditLogger _audit = audit;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public async Task<OperationResult<PaymentRecord>> RecordPaymentAsync(
        string shopId,
        string jobId,
        string method,
        string referenceId,
        long amountPaise,
        string idempotencyKey,
        string actorId,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(idempotencyKey))
        {
            return OperationResult.Fail<PaymentRecord>("invalid_idempotency_key", "Idempotency key is required.");
        }

        if (amountPaise <= 0)
        {
            return OperationResult.Fail<PaymentRecord>("invalid_amount", "Payment amount must be positive.");
        }

        string normalizedMethod = method.Trim().ToLowerInvariant();
        if (normalizedMethod is not ("cash" or "upi_qr" or "gateway"))
        {
            return OperationResult.Fail<PaymentRecord>("unsupported_method", "Allowed methods: cash, upi_qr, gateway.");
        }

        PaymentRecord? existing = await _db.PaymentRecords
            .FirstOrDefaultAsync(p => p.ShopId == shopId && p.IdempotencyKey == idempotencyKey, ct)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            return new OperationResult<PaymentRecord>(true, IsDuplicate: true, existing, null, null);
        }

        string cleanRef = (referenceId ?? string.Empty).Trim();
        if (normalizedMethod == "upi_qr" && cleanRef.Length > 0)
        {
            List<string> existingRefs = await _db.PaymentRecords.AsNoTracking()
                .Where(p => p.ShopId == shopId && p.Method == "upi_qr" && p.Status == "recorded" && p.ReferenceId != "")
                .Select(p => p.ReferenceId)
                .ToListAsync(ct)
                .ConfigureAwait(false);
            if (existingRefs.Contains(cleanRef, StringComparer.OrdinalIgnoreCase))
            {
                return OperationResult.Fail<PaymentRecord>(
                    "duplicate_utr",
                    $"UPI reference '{cleanRef}' has already been recorded for another payment.");
            }
        }

        PrintJob? job = await _db.PrintJobs
            .FirstOrDefaultAsync(j => j.Id == jobId && j.ShopId == shopId, ct)
            .ConfigureAwait(false);
        if (job is null)
        {
            return OperationResult.Fail<PaymentRecord>("job_not_found", "Print job was not found for this shop.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        PaymentRecord payment = new()
        {
            Id = Guid.NewGuid().ToString("N"),
            ShopId = shopId,
            JobId = jobId,
            Method = normalizedMethod,
            ReferenceId = cleanRef,
            AmountPaise = amountPaise,
            CurrencyCode = job.CurrencyCode,
            Status = "recorded",
            IdempotencyKey = idempotencyKey.Trim(),
            RecordedByActorId = actorId,
            CreatedAtMs = nowMs,
        };

        _db.PaymentRecords.Add(payment);
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        await RecomputeJobPaymentStatusAsync(job, ct).ConfigureAwait(false);
        _audit.Add(shopId, "device", actorId, "payment_recorded", "payment_record", payment.Id, new Dictionary<string, object?>
        {
            ["jobId"] = jobId,
            ["method"] = normalizedMethod,
            ["amountPaise"] = amountPaise,
        });
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        return new OperationResult<PaymentRecord>(true, IsDuplicate: false, payment, null, null);
    }

    public async Task<OperationResult<PaymentRecord>> ConfirmUpiPaymentAsync(
        string shopId,
        string jobId,
        string utrReference,
        string idempotencyKey,
        string actorId,
        CancellationToken ct = default)
    {
        string cleanUtr = (utrReference ?? string.Empty).Trim();
        if (cleanUtr.Length is < 6 or > 40 || !cleanUtr.All(c => char.IsAsciiLetterOrDigit(c) || c == '-' || c == '_'))
        {
            return OperationResult.Fail<PaymentRecord>(
                "invalid_utr",
                "UPI UTR / reference must be 6–40 alphanumeric characters.");
        }

        PrintJob? job = await _db.PrintJobs.AsNoTracking()
            .FirstOrDefaultAsync(j => j.Id == jobId && j.ShopId == shopId, ct)
            .ConfigureAwait(false);
        if (job is null)
        {
            return OperationResult.Fail<PaymentRecord>("job_not_found", "Print job was not found for this shop.");
        }

        // Strictly settles the server-authoritative QuotedAmountPaise.
        return await RecordPaymentAsync(
            shopId,
            jobId,
            method: "upi_qr",
            referenceId: cleanUtr,
            amountPaise: job.QuotedAmountPaise,
            idempotencyKey: idempotencyKey,
            actorId: actorId,
            ct: ct).ConfigureAwait(false);
    }

    public async Task<OperationResult<RefundRecord>> RecordRefundAsync(
        string shopId,
        string paymentId,
        long amountPaise,
        string reason,
        string idempotencyKey,
        string actorId,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(idempotencyKey) || string.IsNullOrWhiteSpace(reason))
        {
            return OperationResult.Fail<RefundRecord>("invalid_request", "Idempotency key and refund reason are required.");
        }

        if (amountPaise <= 0)
        {
            return OperationResult.Fail<RefundRecord>("invalid_amount", "Refund amount must be positive.");
        }

        RefundRecord? existing = await _db.RefundRecords
            .FirstOrDefaultAsync(r => r.ShopId == shopId && r.IdempotencyKey == idempotencyKey, ct)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            return new OperationResult<RefundRecord>(true, IsDuplicate: true, existing, null, null);
        }

        PaymentRecord? payment = await _db.PaymentRecords
            .Include(p => p.Job)
            .FirstOrDefaultAsync(p => p.Id == paymentId && p.ShopId == shopId, ct)
            .ConfigureAwait(false);
        if (payment is null)
        {
            return OperationResult.Fail<RefundRecord>("payment_not_found", "Payment record was not found.");
        }

        long refundedSoFar = await _db.RefundRecords
            .Where(r => r.PaymentRecordId == payment.Id)
            .Select(r => (long?)r.AmountPaise)
            .SumAsync(ct)
            .ConfigureAwait(false) ?? 0L;

        if (refundedSoFar + amountPaise > payment.AmountPaise)
        {
            return OperationResult.Fail<RefundRecord>(
                "refund_exceeds_payment",
                $"Refund of {amountPaise} paise exceeds remaining refundable balance of {payment.AmountPaise - refundedSoFar} paise.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        RefundRecord refund = new()
        {
            Id = Guid.NewGuid().ToString("N"),
            ShopId = shopId,
            PaymentRecordId = payment.Id,
            AmountPaise = amountPaise,
            CurrencyCode = payment.CurrencyCode,
            Reason = reason.Trim(),
            IdempotencyKey = idempotencyKey.Trim(),
            RecordedByActorId = actorId,
            CreatedAtMs = nowMs,
        };

        _db.RefundRecords.Add(refund);
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        await RecomputeJobPaymentStatusAsync(payment.Job, ct).ConfigureAwait(false);
        _audit.Add(shopId, "device", actorId, "refund_recorded", "refund_record", refund.Id, new Dictionary<string, object?>
        {
            ["paymentId"] = payment.Id,
            ["amountPaise"] = amountPaise,
            ["reason"] = reason.Trim(),
        });
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        return new OperationResult<RefundRecord>(true, IsDuplicate: false, refund, null, null);
    }

    private async Task RecomputeJobPaymentStatusAsync(PrintJob job, CancellationToken ct)
    {
        long totalPaid = await _db.PaymentRecords
            .Where(p => p.JobId == job.Id && p.Status == "recorded")
            .Select(p => (long?)p.AmountPaise)
            .SumAsync(ct)
            .ConfigureAwait(false) ?? 0L;

        long totalRefunded = await _db.RefundRecords
            .Where(r => r.PaymentRecord.JobId == job.Id)
            .Select(r => (long?)r.AmountPaise)
            .SumAsync(ct)
            .ConfigureAwait(false) ?? 0L;

        long netPaid = totalPaid - totalRefunded;
        job.PaymentStatus = netPaid <= 0
            ? (totalRefunded > 0 ? "refunded" : "unpaid")
            : netPaid >= job.QuotedAmountPaise
                ? "paid"
                : "partial";
    }
}

/// <summary>
/// Optional auditable loyalty ledger with single-use hashed reward tokens.
/// Strictly requires completed AND paid jobs to earn points (prevents replay &amp; self-award abuse).
/// </summary>
public sealed class LoyaltyService(PrintSetuDbContext db, AuditLogger audit, TimeProvider? timeProvider = null)
{
    private readonly PrintSetuDbContext _db = db;
    private readonly AuditLogger _audit = audit;
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;

    public async Task<LoyaltyAccount> GetOrCreateOptInAccountAsync(
        string shopId,
        string anonymousHandle,
        CancellationToken ct = default)
    {
        string cleanHandle = anonymousHandle.Trim();
        LoyaltyAccount? existing = await _db.LoyaltyAccounts
            .FirstOrDefaultAsync(a => a.ShopId == shopId && a.AnonymousHandle == cleanHandle, ct)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            return existing;
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        LoyaltyAccount account = new()
        {
            Id = Guid.NewGuid().ToString("N"),
            ShopId = shopId,
            AnonymousHandle = cleanHandle,
            IsOptIn = true,
            PointsBalance = 0,
            CreatedAtMs = nowMs,
            UpdatedAtMs = nowMs,
        };
        _db.LoyaltyAccounts.Add(account);
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);
        return account;
    }

    public async Task<OperationResult<LoyaltyLedgerEntry>> AwardForCompletedPaidJobAsync(
        string shopId,
        string accountId,
        string jobId,
        long points,
        string idempotencyKey,
        string actorId,
        CancellationToken ct = default)
    {
        if (points <= 0 || string.IsNullOrWhiteSpace(idempotencyKey))
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("invalid_request", "Points must be positive and idempotencyKey is required.");
        }

        LoyaltyLedgerEntry? existing = await _db.LoyaltyLedgerEntries
            .FirstOrDefaultAsync(e => e.AccountId == accountId && e.IdempotencyKey == idempotencyKey, ct)
            .ConfigureAwait(false);
        if (existing is not null)
        {
            return new OperationResult<LoyaltyLedgerEntry>(true, IsDuplicate: true, existing, null, null);
        }

        LoyaltyAccount? account = await _db.LoyaltyAccounts
            .FirstOrDefaultAsync(a => a.Id == accountId && a.ShopId == shopId && a.IsOptIn, ct)
            .ConfigureAwait(false);
        if (account is null)
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("account_not_found", "Opt-in loyalty account was not found.");
        }

        PrintJob? job = await _db.PrintJobs
            .FirstOrDefaultAsync(j => j.Id == jobId && j.ShopId == shopId, ct)
            .ConfigureAwait(false);
        if (job is null)
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("job_not_found", "Job was not found.");
        }

        if (!string.Equals(job.Status, JobStatuses.Completed, StringComparison.Ordinal) ||
            !string.Equals(job.PaymentStatus, "paid", StringComparison.Ordinal))
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>(
                "job_not_eligible",
                "Loyalty points can only be awarded for completed AND paid orders.");
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        LoyaltyLedgerEntry entry = new()
        {
            AccountId = account.Id,
            JobId = job.Id,
            EntryType = "earn",
            PointsDelta = points,
            IdempotencyKey = idempotencyKey.Trim(),
            ActorId = actorId,
            OccurredAtMs = nowMs,
        };

        account.PointsBalance = checked(account.PointsBalance + points);
        account.UpdatedAtMs = nowMs;
        _db.LoyaltyLedgerEntries.Add(entry);
        _audit.Add(shopId, "device", actorId, "loyalty_points_awarded", "loyalty_account", account.Id, new Dictionary<string, object?>
        {
            ["jobId"] = job.Id,
            ["points"] = points,
        });
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        return new OperationResult<LoyaltyLedgerEntry>(true, IsDuplicate: false, entry, null, null);
    }

    public async Task<(bool Ok, string? PlaintextToken, long ExpiresAtMs, string? Error)> IssueOneTimeRewardTokenAsync(
        string shopId,
        string accountId,
        int ttlHours = 24,
        CancellationToken ct = default)
    {
        bool exists = await _db.LoyaltyAccounts
            .AnyAsync(a => a.Id == accountId && a.ShopId == shopId && a.IsOptIn, ct)
            .ConfigureAwait(false);
        if (!exists)
        {
            return (false, null, 0, "Opt-in loyalty account was not found.");
        }

        string plaintext = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24))
            .Replace('+', '-').Replace('/', '_').TrimEnd('=');
        string hash = HashToken(plaintext);
        long expiresAtMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds() + (Math.Clamp(ttlHours, 1, 168) * 3_600_000L);

        _db.RewardTokens.Add(new RewardToken
        {
            Id = Guid.NewGuid().ToString("N"),
            AccountId = accountId,
            TokenHash = hash,
            Status = "issued",
            ExpiresAtMs = expiresAtMs,
        });
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);
        return (true, plaintext, expiresAtMs, null);
    }

    public async Task<OperationResult<LoyaltyLedgerEntry>> RedeemRewardTokenAsync(
        string shopId,
        string accountId,
        string plaintextToken,
        string jobId,
        long pointsCost,
        string actorId,
        CancellationToken ct = default)
    {
        if (pointsCost <= 0 || string.IsNullOrWhiteSpace(plaintextToken))
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("invalid_request", "Token and positive pointsCost are required.");
        }

        string tokenHash = HashToken(plaintextToken.Trim());
        RewardToken? token = await _db.RewardTokens
            .Include(t => t.Account)
            .FirstOrDefaultAsync(t => t.TokenHash == tokenHash && t.AccountId == accountId && t.Account.ShopId == shopId, ct)
            .ConfigureAwait(false);

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        if (token is null || !string.Equals(token.Status, "issued", StringComparison.Ordinal) || token.ExpiresAtMs <= nowMs)
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("invalid_or_replayed_token", "Reward token is invalid, expired, or already redeemed.");
        }

        if (token.Account.PointsBalance < pointsCost)
        {
            return OperationResult.Fail<LoyaltyLedgerEntry>("insufficient_points", "Loyalty account does not have enough points.");
        }

        token.Status = "redeemed";
        token.RedeemedAtMs = nowMs;
        token.RedeemedJobId = jobId;
        token.Account.PointsBalance -= pointsCost;
        token.Account.UpdatedAtMs = nowMs;

        LoyaltyLedgerEntry entry = new()
        {
            AccountId = accountId,
            JobId = jobId,
            EntryType = "redeem",
            PointsDelta = -pointsCost,
            IdempotencyKey = $"redeem:{token.Id}",
            ActorId = actorId,
            OccurredAtMs = nowMs,
        };

        _db.LoyaltyLedgerEntries.Add(entry);
        _audit.Add(shopId, "device", actorId, "loyalty_reward_redeemed", "loyalty_account", accountId, new Dictionary<string, object?>
        {
            ["jobId"] = jobId,
            ["pointsCost"] = pointsCost,
        });
        await _db.SaveChangesAsync(ct).ConfigureAwait(false);

        return new OperationResult<LoyaltyLedgerEntry>(true, IsDuplicate: false, entry, null, null);
    }

    private static string HashToken(string plaintext) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(plaintext)));
}

/// <summary>
/// Generates local SQLite daily operations &amp; financial reports in integer paise.
/// Works 100% offline with cloud disabled.
/// </summary>
public sealed class ReportsService(PrintSetuDbContext db)
{
    private readonly PrintSetuDbContext _db = db;

    public async Task<DailyOperationsReport> BuildDailySummaryAsync(
        string shopId,
        DateOnly utcDate,
        CancellationToken ct = default)
    {
        long startMs = new DateTimeOffset(utcDate.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc)).ToUnixTimeMilliseconds();
        long endMs = startMs + 86_400_000L;

        List<string> jobStatuses = await _db.PrintJobs.AsNoTracking()
            .Where(j => j.ShopId == shopId && j.CreatedAtMs >= startMs && j.CreatedAtMs < endMs)
            .Select(j => j.Status)
            .ToListAsync(ct)
            .ConfigureAwait(false);

        Dictionary<string, int> byStatus = jobStatuses
            .GroupBy(s => s, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Count(), StringComparer.Ordinal);

        var payments = await _db.PaymentRecords.AsNoTracking()
            .Where(p => p.ShopId == shopId && p.CreatedAtMs >= startMs && p.CreatedAtMs < endMs && p.Status == "recorded")
            .Select(p => new { p.Method, p.AmountPaise })
            .ToListAsync(ct)
            .ConfigureAwait(false);

        Dictionary<string, long> byMethod = payments
            .GroupBy(p => p.Method, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Sum(x => x.AmountPaise), StringComparer.Ordinal);

        long gross = payments.Sum(p => p.AmountPaise);
        long refunded = await _db.RefundRecords.AsNoTracking()
            .Where(r => r.ShopId == shopId && r.CreatedAtMs >= startMs && r.CreatedAtMs < endMs)
            .Select(r => (long?)r.AmountPaise)
            .SumAsync(ct)
            .ConfigureAwait(false) ?? 0L;

        int outboxPending = await _db.CloudSyncOutbox.AsNoTracking()
            .CountAsync(o => o.ShopId == shopId && o.Status == "pending", ct)
            .ConfigureAwait(false);

        return new DailyOperationsReport(
            ShopId: shopId,
            DateUtc: utcDate.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture),
            TotalOrders: jobStatuses.Count,
            OrdersByStatus: byStatus,
            GrossCollectedPaise: gross,
            TotalRefundedPaise: refunded,
            NetCollectedPaise: gross - refunded,
            CollectedByMethodPaise: byMethod,
            PendingCloudOutboxCount: outboxPending);
    }

    public static string BuildDailyClosingCsv(DailyOperationsReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        static string Cell(string? raw)
        {
            string s = (raw ?? string.Empty).Replace("\"", "\"\"");
            if (s.Length > 0 && s[0] is '=' or '+' or '-' or '@' or '\t' or '\r')
            {
                s = "'" + s;
            }

            return $"\"{s}\"";
        }

        static string Rupees(long paise) =>
            string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:0.00}", paise / 100m);

        StringBuilder sb = new();
        sb.AppendLine("Category,Key,Value");
        sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("meta")},{Cell("date_utc")},{Cell(report.DateUtc)}");
        sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("meta")},{Cell("total_orders")},{report.TotalOrders}");
        foreach (KeyValuePair<string, int> kv in report.OrdersByStatus.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("status")},{Cell(kv.Key)},{kv.Value}");
        }

        foreach (KeyValuePair<string, long> kv in report.CollectedByMethodPaise.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("payment_method_inr")},{Cell(kv.Key)},{Rupees(kv.Value)}");
        }

        sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("summary_inr")},{Cell("gross_collected")},{Rupees(report.GrossCollectedPaise)}");
        sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("summary_inr")},{Cell("total_refunded")},{Rupees(report.TotalRefundedPaise)}");
        sb.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{Cell("summary_inr")},{Cell("net_collected")},{Rupees(report.NetCollectedPaise)}");
        return sb.ToString();
    }
}
