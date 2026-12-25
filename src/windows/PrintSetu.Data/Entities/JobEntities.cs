using PrintSetu.Contracts;

namespace PrintSetu.Data.Entities;

/// <summary>
/// Canonical job lifecycle states (ARCHITECTURE.md §4).
/// </summary>
public static class JobStatuses
{
    public const string Received = JobStatusCodes.Received;
    public const string Validating = JobStatusCodes.Validating;
    public const string Quoted = JobStatusCodes.Quoted;
    public const string AwaitingConfirmation = JobStatusCodes.AwaitingConfirmation;
    public const string Accepted = JobStatusCodes.Accepted;
    public const string Queued = JobStatusCodes.Queued;
    public const string Processing = JobStatusCodes.Processing;
    public const string SpoolerSubmitted = JobStatusCodes.SpoolerSubmitted;
    public const string SpoolerUncertain = JobStatusCodes.SpoolerUncertain;
    public const string AwaitingOperatorConfirmation = JobStatusCodes.AwaitingOperatorConfirmation;
    public const string Completed = JobStatusCodes.Completed;
    public const string Failed = JobStatusCodes.Failed;
    public const string Cancelled = JobStatusCodes.Cancelled;
    public const string Expired = JobStatusCodes.Expired;

    /// <summary>
    /// States whose documents may be eligible for retention deletion once hold is off and expired.
    /// Note: Failed and SpoolerUncertain are intentionally excluded until resolved by an operator.
    /// </summary>
    public static readonly IReadOnlySet<string> RetentionDeletableStates = new HashSet<string>(StringComparer.Ordinal)
    {
        Completed,
        Cancelled,
        Expired,
    };
}

public sealed class JobDocument
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;

    /// <summary>Opaque relative vault key (e.g., aa/bb/&lt;uuid&gt;.bin). Never derived from original filename.</summary>
    public string StorageKey { get; set; } = string.Empty;

    /// <summary>Sanitized display name only — never used as a filesystem path.</summary>
    public string OriginalFileName { get; set; } = string.Empty;

    public string ContentType { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    public string Sha256Hex { get; set; } = string.Empty;
    public int? PageCount { get; set; }
    public bool IsDeleted { get; set; }
    public long? DeletedAtMs { get; set; }
    public long CreatedAtMs { get; set; }
}

public sealed class PrintJob
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string? CounterId { get; set; }
    public string JobNumber { get; set; } = string.Empty;
    public string ClientScope { get; set; } = string.Empty;
    public string IdempotencyKey { get; set; } = string.Empty;
    public string SourceChannel { get; set; } = "qr_lan";
    public string Status { get; set; } = JobStatuses.Received;
    public bool IsHoldEnabled { get; set; }
    public string? PrinterId { get; set; }
    public long QuotedAmountPaise { get; set; }
    public string CurrencyCode { get; set; } = "INR";
    public int QuoteVersion { get; set; }
    public string PricingSnapshotJson { get; set; } = "{}";
    public string PaymentStatus { get; set; } = "unpaid";
    public string? AccessTokenHash { get; set; }
    public long? AccessTokenExpiresAtMs { get; set; }
    public long? CompletedAtMs { get; set; }
    public long? RetentionExpiresAtMs { get; set; }
    public long CreatedAtMs { get; set; }
    public long UpdatedAtMs { get; set; }

    public ICollection<PrintJobItem> Items { get; set; } = [];
    public ICollection<JobStateEvent> StateEvents { get; set; } = [];
}

public sealed class PrintJobItem
{
    public string Id { get; set; } = string.Empty;
    public string JobId { get; set; } = string.Empty;
    public PrintJob Job { get; set; } = null!;
    public string DocumentId { get; set; } = string.Empty;
    public JobDocument Document { get; set; } = null!;
    public int Copies { get; set; } = 1;
    public string PageRange { get; set; } = "all";
    public string ColorMode { get; set; } = "bw";
    public string PaperSize { get; set; } = "A4";
    public string Orientation { get; set; } = "portrait";
    public string DuplexMode { get; set; } = "simplex";
    public string ScalingMode { get; set; } = "fit";
    public int PageCount { get; set; }
    public long LineAmountPaise { get; set; }
}

public sealed class JobStateEvent
{
    public long Id { get; set; }
    public string JobId { get; set; } = string.Empty;
    public PrintJob Job { get; set; } = null!;
    public string FromStatus { get; set; } = string.Empty;
    public string ToStatus { get; set; } = string.Empty;
    public string ActorType { get; set; } = string.Empty;
    public string ActorId { get; set; } = string.Empty;
    public string Reason { get; set; } = string.Empty;
    public long OccurredAtMs { get; set; }
}

public sealed class Quote
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string? JobId { get; set; }
    public int QuoteVersion { get; set; } = 1;
    public long AmountPaise { get; set; }
    public long TaxPaise { get; set; }
    public long DiscountPaise { get; set; }
    public string CurrencyCode { get; set; } = "INR";
    public string BreakdownJson { get; set; } = "{}";
    public long ExpiresAtMs { get; set; }
    public long? AcceptedAtMs { get; set; }
    public long CreatedAtMs { get; set; }
}

public sealed class PaymentRecord
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string JobId { get; set; } = string.Empty;
    public PrintJob Job { get; set; } = null!;
    public string Method { get; set; } = "cash";
    public string ReferenceId { get; set; } = string.Empty;
    public long AmountPaise { get; set; }
    public string CurrencyCode { get; set; } = "INR";
    public string Status { get; set; } = "pending";
    public string IdempotencyKey { get; set; } = string.Empty;
    public string RecordedByActorId { get; set; } = string.Empty;
    public long CreatedAtMs { get; set; }
}

public sealed class RefundRecord
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string PaymentRecordId { get; set; } = string.Empty;
    public PaymentRecord PaymentRecord { get; set; } = null!;
    public long AmountPaise { get; set; }
    public string CurrencyCode { get; set; } = "INR";
    public string Reason { get; set; } = string.Empty;
    public string IdempotencyKey { get; set; } = string.Empty;
    public string RecordedByActorId { get; set; } = string.Empty;
    public long CreatedAtMs { get; set; }
}
