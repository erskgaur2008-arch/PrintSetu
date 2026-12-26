namespace PrintSetu.Contracts;

/// <summary>
/// Request from PrintSetu Desktop to link this Windows PC to a Shop's Cloud Dashboard
/// using the shop's Login ID and password. The password is sent once over HTTPS to
/// exchange for a scoped PC sync token and is never persisted on disk.
/// </summary>
public sealed record LinkPcSyncRequest(
    string LoginId,
    string Password,
    string? MachineName = null,
    string? CloudBaseUrl = null);

/// <summary>
/// Minimal non-secret printer summary included in PC-to-Cloud sync snapshots.
/// </summary>
public sealed record PcSyncPrinterDto(
    string Name,
    string Status,
    bool IsDefault);

/// <summary>
/// Anonymized recent job entry (zero customer names, phones, or filenames).
/// </summary>
public sealed record PcSyncJobDto(
    string JobNumber,
    string Status,
    string SourceChannel,
    long QuotedAmountPaise,
    string PaymentStatus,
    string CreatedAtIso);

/// <summary>
/// Payload pushed periodically by PrintSetu.LocalService to POST /api/v1/shop/sync/push.
/// </summary>
public sealed record PcSyncPushPayload(
    string MachineName,
    string ServiceVersion,
    string DatabaseStatus,
    string VaultStatus,
    int PendingJobsCount,
    int PrintingJobsCount,
    int CompletedTodayCount,
    int FailedJobsCount,
    long RevenueTodayPaise,
    IReadOnlyList<PcSyncPrinterDto> Printers,
    IReadOnlyList<PcSyncJobDto> RecentJobs);

/// <summary>
/// Response from POST /api/v1/shop/pc-link.
/// </summary>
public sealed record PcSyncLinkResponse(
    string SyncToken,
    string ShopId,
    string ShopSlug,
    string ShopName,
    string LoginId,
    string PlanCode,
    string PlanName,
    string ExpiresAtIso,
    int GraceDays,
    int MaxCounters,
    int MaxPrinters,
    IReadOnlyList<string> Features);

/// <summary>
/// Safe local view of PC-to-Cloud dashboard sync state (never exposes raw SyncToken).
/// </summary>
public sealed record PcSyncStatusSnapshot(
    bool IsLinked,
    string CloudBaseUrl,
    string ShopId,
    string ShopSlug,
    string ShopName,
    string LoginId,
    string MachineName,
    string? LastSyncedAtIso,
    string? LastError,
    string Message);
