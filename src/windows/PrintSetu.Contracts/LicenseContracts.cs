namespace PrintSetu.Contracts;

/// <summary>
/// Request to activate a shop using an offline signed PSETU1 license token.
/// </summary>
public sealed record ActivateOfflineLicenseRequest(
    string Token,
    string TrustedPublicKeySpkiBase64);

/// <summary>
/// Request to check/refresh shop activation status from the PrintSetu Cloud status endpoint.
/// </summary>
public sealed record CheckCloudLicenseRequest(
    string ShopIdOrSlug,
    string? CloudBaseUrl = null);

/// <summary>
/// Unified local view of the shop's current subscription activation state.
/// </summary>
public sealed record ShopActivationSnapshot(
    bool IsActivated,
    string Status,
    bool AllowsOperation,
    string Source,
    string ShopId,
    string ShopSlug,
    string ShopName,
    string PlanCode,
    string PlanName,
    string ExpiresAtIso,
    long DaysRemaining,
    int GraceDays,
    int MaxCounters,
    int MaxPrinters,
    IReadOnlyList<string> Features,
    string? LicenseId,
    string? TrustedPublicKeySpkiBase64,
    string? CloudBaseUrl,
    string? LastCheckedAtIso,
    string Message);

/// <summary>
/// JSON payload returned by GET /api/v1/public/license-status (zero owner PII).
/// </summary>
public sealed record CloudLicenseStatusPayload(
    string ShopId,
    string Slug,
    string Status,
    bool AllowsOperation,
    string PlanCode,
    string ExpiresAtIso,
    int GraceDays,
    long DaysRemaining,
    int MaxCounters,
    int MaxPrinters,
    IReadOnlyList<string> Features,
    string CheckedAtIso);
