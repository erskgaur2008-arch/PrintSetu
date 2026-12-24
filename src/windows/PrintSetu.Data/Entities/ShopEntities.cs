namespace PrintSetu.Data.Entities;

public sealed class Shop
{
    public string Id { get; set; } = string.Empty;
    public string Slug { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string? LogoDocumentId { get; set; }
    public string Address { get; set; } = string.Empty;
    public string Phone { get; set; } = string.Empty;
    public string WhatsApp { get; set; } = string.Empty;
    public string OpeningHoursJson { get; set; } = "{}";
    public string SupportInfo { get; set; } = string.Empty;
    public string CurrencyCode { get; set; } = "INR";
    public int RetentionHours { get; set; } = 24;
    public bool IsActive { get; set; } = true;
    public long CreatedAtMs { get; set; }
    public long UpdatedAtMs { get; set; }
}

public sealed class Counter
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string Code { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public bool IsActive { get; set; } = true;
    public long CreatedAtMs { get; set; }
}

public sealed class User
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string Username { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string RoleCode { get; set; } = "counter";
    public string PasswordHash { get; set; } = string.Empty;
    public bool IsActive { get; set; } = true;
    public long CreatedAtMs { get; set; }
    public long UpdatedAtMs { get; set; }
}

public sealed class DevicePairing
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string? CounterId { get; set; }
    public string DeviceName { get; set; } = string.Empty;
    public string RoleCode { get; set; } = "counter";
    public string CertFingerprintSha256 { get; set; } = string.Empty;
    public string TokenHash { get; set; } = string.Empty;
    public long PairedAtMs { get; set; }
    public long ExpiresAtMs { get; set; }
    public long? RevokedAtMs { get; set; }
}

public sealed class ServiceDefinition
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string Code { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public bool IsActive { get; set; } = true;
    public int SortOrder { get; set; }
}

public sealed class PriceRule
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string ServiceId { get; set; } = string.Empty;
    public ServiceDefinition Service { get; set; } = null!;
    public string? CounterId { get; set; }
    public string PaperSize { get; set; } = "A4";
    public bool IsColour { get; set; }
    public bool IsDuplex { get; set; }

    /// <summary>Integer minor units (e.g., paise). Never floating point.</summary>
    public long UnitPricePaise { get; set; }

    /// <summary>Integer minor units (e.g., paise). Never floating point.</summary>
    public long MinChargePaise { get; set; }

    public string CurrencyCode { get; set; } = "INR";
    public int RuleVersion { get; set; } = 1;
    public long EffectiveFromMs { get; set; }
    public bool IsActive { get; set; } = true;
}

public sealed class TaxRule
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string Name { get; set; } = string.Empty;

    /// <summary>Basis points (e.g., 1800 = 18.00%). Never floating point.</summary>
    public int RateBasisPoints { get; set; }

    public bool IsInclusive { get; set; }
    public bool IsActive { get; set; } = true;
}

public sealed class PrinterRecord
{
    public string Id { get; set; } = string.Empty;
    public string ShopId { get; set; } = string.Empty;
    public Shop Shop { get; set; } = null!;
    public string SystemName { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string DriverName { get; set; } = string.Empty;
    public bool IsColourCapable { get; set; }
    public bool SupportsDuplex { get; set; }
    public string SupportedPaperSizesJson { get; set; } = "[\"A4\"]";
    public bool IsEnabled { get; set; } = true;
    public bool IsDefaultColour { get; set; }
    public bool IsDefaultBw { get; set; }
    public long UpdatedAtMs { get; set; }
}

public sealed class PrinterStatusSnapshot
{
    public long Id { get; set; }
    public string PrinterId { get; set; } = string.Empty;
    public PrinterRecord Printer { get; set; } = null!;
    public string Availability { get; set; } = "unknown";
    public string StatusText { get; set; } = string.Empty;
    public string ConsumablesStatus { get; set; } = "unavailable";
    public int QueueLength { get; set; }
    public long CapturedAtMs { get; set; }
}
