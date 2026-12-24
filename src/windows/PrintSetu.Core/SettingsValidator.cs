using System.Net;
using System.Text.RegularExpressions;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Result of validating a configuration object.
/// </summary>
public sealed record ValidationResult(bool IsValid, IReadOnlyDictionary<string, string> Errors)
{
    public static ValidationResult Success { get; } = new(true, new Dictionary<string, string>());

    public static ValidationResult Failed(Dictionary<string, string> errors) => new(false, errors);
}

/// <summary>
/// Validates LocalServiceSettings against security and operational invariants.
/// </summary>
public static partial class SettingsValidator
{
    public const int MinPort = 1024;
    public const int MaxPort = 65535;
    public const int MinRetentionHours = 1;
    public const int MaxRetentionHours = 720; // 30 days
    public const long MinUploadBytes = 1L * 1024 * 1024; // 1 MiB
    public const long MaxUploadBytesLimit = 250L * 1024 * 1024; // 250 MiB
    public const int MaxShopNameLength = 100;

    [GeneratedRegex("^[A-Za-z0-9._-]+$")]
    private static partial Regex SafePipeNameRegex();

    public static ValidationResult Validate(LocalServiceSettings settings, bool allowNonLoopbackBind = false)
    {
        ArgumentNullException.ThrowIfNull(settings);

        Dictionary<string, string> errors = new(StringComparer.OrdinalIgnoreCase);

        if (string.IsNullOrWhiteSpace(settings.ShopName))
        {
            errors["shopName"] = "Shop name is required.";
        }
        else if (settings.ShopName.Trim().Length > MaxShopNameLength)
        {
            errors["shopName"] = $"Shop name must not exceed {MaxShopNameLength} characters.";
        }

        if (string.IsNullOrWhiteSpace(settings.BindHost))
        {
            errors["bindHost"] = "Bind host is required.";
        }
        else if (!IPAddress.TryParse(settings.BindHost, out IPAddress? parsedIp))
        {
            errors["bindHost"] = "Bind host must be a valid IP address (for example, 127.0.0.1).";
        }
        else if (!allowNonLoopbackBind && !IPAddress.IsLoopback(parsedIp))
        {
            errors["bindHost"] = "Only loopback binding (127.0.0.1 or ::1) is permitted before Phase 6 TLS/pairing is enabled.";
        }
        else if (parsedIp.Equals(IPAddress.Any) || parsedIp.Equals(IPAddress.IPv6Any))
        {
            errors["bindHost"] = "Wildcard binding (0.0.0.0 or ::) is prohibited by default for security.";
        }

        if (settings.BindPort is < MinPort or > MaxPort)
        {
            errors["bindPort"] = $"Port must be between {MinPort} and {MaxPort}.";
        }

        if (string.IsNullOrWhiteSpace(settings.PipeName) ||
            settings.PipeName.Length > 80 ||
            !SafePipeNameRegex().IsMatch(settings.PipeName))
        {
            errors["pipeName"] = "Pipe name must contain only letters, digits, '.', '_', or '-' (max 80 characters).";
        }

        if (settings.DocumentRetentionHours is < MinRetentionHours or > MaxRetentionHours)
        {
            errors["documentRetentionHours"] = $"Retention must be between {MinRetentionHours} and {MaxRetentionHours} hours.";
        }

        if (settings.MaxUploadBytes is < MinUploadBytes or > MaxUploadBytesLimit)
        {
            errors["maxUploadBytes"] = $"Max upload size must be between {MinUploadBytes} and {MaxUploadBytesLimit} bytes.";
        }

        return errors.Count == 0 ? ValidationResult.Success : ValidationResult.Failed(errors);
    }

    public static LocalServiceSettings ApplyUpdate(
        LocalServiceSettings current,
        UpdateLocalServiceSettingsRequest update)
    {
        ArgumentNullException.ThrowIfNull(current);
        ArgumentNullException.ThrowIfNull(update);

        return current with
        {
            ShopName = update.ShopName?.Trim() ?? string.Empty,
            BindPort = update.BindPort,
            DocumentRetentionHours = update.DocumentRetentionHours,
            MaxUploadBytes = update.MaxUploadBytes,
        };
    }
}
