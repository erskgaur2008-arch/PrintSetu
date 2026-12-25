namespace PrintSetu.Contracts;

public sealed record CreatePairingCodeRequest(
    string ShopId,
    string RoleCode,
    string? CounterId = null,
    int TtlMinutes = 5);

public sealed record PairingCodeResponse(
    string Code,
    string ShopId,
    string RoleCode,
    string? CounterId,
    long ExpiresAtMs);

public sealed record PairDeviceRequest(
    string PairingCode,
    string DeviceName,
    string? CertFingerprintSha256 = null);

public sealed record PairDeviceResponse(
    string DeviceId,
    string ShopId,
    string? CounterId,
    string RoleCode,
    string AccessToken,
    long ExpiresAtMs);

public sealed record PublicShopResponse(
    string Id,
    string Slug,
    string Name,
    string Address,
    string Phone,
    string WhatsApp,
    string OpeningHoursJson,
    string SupportInfo,
    string CurrencyCode,
    IReadOnlyList<PublicCounterDto> Counters,
    IReadOnlyList<PublicServiceDto> Services,
    IReadOnlyList<PublicPriceRuleDto> PriceRules,
    IReadOnlyList<PublicTaxRuleDto> TaxRules);

public sealed record PublicCounterDto(string Id, string Code, string Name);

public sealed record PublicServiceDto(string Id, string Code, string Name, string Description);

public sealed record PublicPriceRuleDto(
    string Id,
    string ServiceCode,
    string? CounterId,
    string PaperSize,
    bool IsColour,
    bool IsDuplex,
    long UnitPricePaise,
    long MinChargePaise,
    string CurrencyCode,
    int RuleVersion);

public sealed record PublicTaxRuleDto(string Id, string Name, int RateBasisPoints, bool IsInclusive);

public sealed record UploadDocumentResponse(
    string DocumentId,
    string FileName,
    string ContentType,
    long SizeBytes,
    int PageCount,
    string UploadToken,
    long UploadTokenExpiresAtMs);

public sealed record CreatePublicJobItemDto(
    string DocumentId,
    string UploadToken,
    string ServiceCode,
    string PaperSize,
    string ColorMode,
    string Orientation,
    string DuplexMode,
    string ScalingMode,
    int Copies,
    string PageRange);

public sealed record CreatePublicJobRequest(
    string? CounterId,
    string IdempotencyKey,
    IReadOnlyList<CreatePublicJobItemDto> Items);

public sealed record PublicJobReceiptResponse(
    string JobId,
    string JobNumber,
    bool IsDuplicate,
    string Status,
    int QuoteVersion,
    long QuotedAmountPaise,
    string CurrencyCode,
    string PricingBreakdownJson,
    string? StatusToken,
    long? StatusTokenExpiresAtMs);

public sealed record AcceptJobQuoteRequest(
    int ExpectedQuoteVersion,
    long ExpectedTotalPaise);

public sealed record JobStatusTimelineItemDto(
    string FromStatus,
    string ToStatus,
    string Reason,
    long OccurredAtMs);

public sealed record JobItemSummaryDto(
    string DocumentName,
    string ContentType,
    int Copies,
    string PageRange,
    string ColorMode,
    string PaperSize,
    string Orientation,
    string DuplexMode,
    string ScalingMode,
    int PageCount,
    long LineAmountPaise);

public sealed record PublicJobStatusResponse(
    string JobId,
    string JobNumber,
    string Status,
    long QuotedAmountPaise,
    string CurrencyCode,
    int QuoteVersion,
    string PaymentStatus,
    long CreatedAtMs,
    long UpdatedAtMs,
    long? CompletedAtMs,
    IReadOnlyList<JobItemSummaryDto> Items,
    IReadOnlyList<JobStatusTimelineItemDto> Timeline);

public sealed record DispatchJobRequest(string? ExplicitPrinterName = null);

public sealed record CompleteJobRequest(string? Note = null);

public sealed record CancelJobRequest(string Reason);

public sealed record CreatePriceRuleRequest(
    string ShopId,
    string ServiceCode,
    string? CounterId,
    string PaperSize,
    bool IsColour,
    bool IsDuplex,
    long UnitPricePaise,
    long MinChargePaise,
    string CurrencyCode = "INR");

public sealed record PairedDeviceSummaryDto(
    string Id,
    string ShopId,
    string? CounterId,
    string DeviceName,
    string RoleCode,
    long PairedAtMs,
    long ExpiresAtMs,
    long? RevokedAtMs);

public sealed record StaffJobSummaryDto(
    string JobId,
    string JobNumber,
    string Status,
    string SourceChannel,
    string? CounterId,
    bool IsHoldEnabled,
    long QuotedAmountPaise,
    string CurrencyCode,
    string PaymentStatus,
    long CreatedAtMs,
    long UpdatedAtMs);

public sealed record ShopProfilePayload(
    string Slug,
    string Name,
    string Address,
    string Phone,
    string WhatsApp,
    string OpeningHoursJson,
    string SupportInfo,
    string CurrencyCode,
    long ExportedAtMs);

public sealed record SignedShopProfileEnvelope(
    string Format,
    string Algorithm,
    string KeyId,
    string PublicKeySpkiBase64,
    string CanonicalPayloadJson,
    string SignatureBase64);
