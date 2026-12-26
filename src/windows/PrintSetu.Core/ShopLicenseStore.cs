using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Crash-safe, atomic local persistence for shop activation state (offline PSETU1 license
/// token and/or cached online status from the PrintSetu Cloud API).
/// Re-evaluates expiry and grace-period status dynamically on every read.
/// </summary>
public sealed partial class ShopLicenseStore : IDisposable
{
    public const string DefaultCloudBaseUrl = "https://printsetu-admin-cloud-556215778605.asia-east1.run.app";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _licensePath;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private PersistedLicenseState? _cached;

    public ShopLicenseStore(string dataDirectory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        DataDirectory = Path.GetFullPath(dataDirectory);
        _licensePath = PrintSetuPaths.GetLicenseFilePath(DataDirectory);
    }

    public string DataDirectory { get; }

    public string LicenseFilePath => _licensePath;

    public async Task<ShopActivationSnapshot> LoadAndGetSnapshotAsync(
        DateTimeOffset? nowOverride = null,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            _cached = await ReadFromDiskInternalAsync(cancellationToken).ConfigureAwait(false);
            return EvaluateSnapshot(_cached, nowOverride ?? DateTimeOffset.UtcNow);
        }
        finally
        {
            _gate.Release();
        }
    }

    public ShopActivationSnapshot GetSnapshot(DateTimeOffset? nowOverride = null)
    {
        return EvaluateSnapshot(_cached, nowOverride ?? DateTimeOffset.UtcNow);
    }

    public async Task<(bool Ok, ShopActivationSnapshot Snapshot, ApiError? Error)> ActivateOfflineAsync(
        ActivateOfflineLicenseRequest request,
        DateTimeOffset? nowOverride = null,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.Token))
        {
            return (false, GetSnapshot(nowOverride), new ApiError("missing_token", "Paste a PSETU1 license key to activate."));
        }

        if (string.IsNullOrWhiteSpace(request.TrustedPublicKeySpkiBase64))
        {
            return (false, GetSnapshot(nowOverride), new ApiError("missing_public_key", "Enter your Super Admin public verification key (SPKI base64)."));
        }

        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;
        LicenseVerificationResult verify = SubscriptionLicenseService.VerifyToken(
            request.Token.Trim(),
            request.TrustedPublicKeySpkiBase64.Trim(),
            now);

        if (verify.Payload is null ||
            verify.Status is LicenseStatus.InvalidFormat or LicenseStatus.InvalidSignature or LicenseStatus.UntrustedIssuer)
        {
            return (
                false,
                GetSnapshot(now),
                new ApiError("invalid_license", verify.Message));
        }

        SubscriptionLicensePayload payload = verify.Payload;
        string expiresIso = DateTimeOffset.FromUnixTimeMilliseconds(payload.ExpiresAtMs).UtcDateTime
            .ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        PersistedLicenseState next = new(
            Source: "offline_token",
            OfflineToken: request.Token.Trim(),
            TrustedPublicKeySpkiBase64: request.TrustedPublicKeySpkiBase64.Trim(),
            CloudBaseUrl: _cached?.CloudBaseUrl ?? DefaultCloudBaseUrl,
            ShopId: payload.ShopId,
            ShopSlug: payload.ShopSlug,
            ShopName: payload.ShopName,
            PlanCode: payload.PlanCode,
            PlanName: payload.PlanName,
            ExpiresAtIso: expiresIso,
            GraceDays: Math.Max(0, payload.GraceDays),
            MaxCounters: Math.Max(1, payload.MaxCounters),
            MaxPrinters: Math.Max(1, payload.MaxPrinters),
            Features: payload.Features,
            LicenseId: payload.LicenseId,
            Suspended: false,
            LastCheckedAtIso: now.UtcDateTime.ToString("O", CultureInfo.InvariantCulture));

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await WriteAtomicInternalAsync(next, cancellationToken).ConfigureAwait(false);
            _cached = next;
            return (true, EvaluateSnapshot(next, now), null);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<ShopActivationSnapshot> ApplyCloudStatusAsync(
        string cloudBaseUrl,
        CloudLicenseStatusPayload payload,
        DateTimeOffset? nowOverride = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(payload);
        string normalizedUrl = ValidateAndNormalizeCloudBaseUrl(cloudBaseUrl);
        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;

        bool suspended = string.Equals(payload.Status, "suspended", StringComparison.OrdinalIgnoreCase);
        PersistedLicenseState next = new(
            Source: "cloud_status",
            OfflineToken: _cached?.OfflineToken,
            TrustedPublicKeySpkiBase64: _cached?.TrustedPublicKeySpkiBase64,
            CloudBaseUrl: normalizedUrl,
            ShopId: payload.ShopId,
            ShopSlug: payload.Slug,
            ShopName: !string.IsNullOrWhiteSpace(_cached?.ShopName) && string.Equals(_cached?.ShopId, payload.ShopId, StringComparison.Ordinal)
                ? _cached!.ShopName
                : payload.Slug,
            PlanCode: payload.PlanCode,
            PlanName: payload.PlanCode,
            ExpiresAtIso: payload.ExpiresAtIso,
            GraceDays: Math.Max(0, payload.GraceDays),
            MaxCounters: Math.Max(1, payload.MaxCounters),
            MaxPrinters: Math.Max(1, payload.MaxPrinters),
            Features: payload.Features ?? [],
            LicenseId: _cached?.LicenseId,
            Suspended: suspended,
            LastCheckedAtIso: now.UtcDateTime.ToString("O", CultureInfo.InvariantCulture));

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await WriteAtomicInternalAsync(next, cancellationToken).ConfigureAwait(false);
            _cached = next;
            return EvaluateSnapshot(next, now);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<ShopActivationSnapshot> ClearAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (File.Exists(_licensePath))
            {
                File.Delete(_licensePath);
            }
            _cached = null;
            return EvaluateSnapshot(null, DateTimeOffset.UtcNow);
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <summary>
    /// Validates and normalizes the cloud API base URL. Permits HTTPS endpoints globally,
    /// and HTTP strictly on loopback (localhost / 127.0.0.1) for local testing.
    /// </summary>
    public static string ValidateAndNormalizeCloudBaseUrl(string? rawUrl)
    {
        string candidate = string.IsNullOrWhiteSpace(rawUrl) ? DefaultCloudBaseUrl : rawUrl.Trim().TrimEnd('/');
        if (!Uri.TryCreate(candidate, UriKind.Absolute, out Uri? uri))
        {
            throw new ArgumentException("Cloud API URL is not a valid absolute URL.");
        }

        bool isHttps = string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
        bool isLoopbackHttp =
            string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
            (string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase) || uri.Host == "127.0.0.1");

        if (!isHttps && !isLoopbackHttp)
        {
            throw new ArgumentException("Cloud API URL must use HTTPS (HTTP is only allowed for localhost testing).");
        }

        if (!string.IsNullOrEmpty(uri.UserInfo))
        {
            throw new ArgumentException("Cloud API URL must not embed credentials.");
        }

        return uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
    }

    /// <summary>
    /// Builds the safe query URL for GET /api/v1/public/license-status.
    /// Auto-detects shopId (starts with "shop-") vs slug.
    /// </summary>
    public static Uri BuildCloudStatusUri(string? cloudBaseUrl, string shopIdOrSlug)
    {
        string trimmed = (shopIdOrSlug ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(trimmed) || !IdentifierRegex().IsMatch(trimmed))
        {
            throw new ArgumentException("Shop ID or slug must contain only letters, digits, hyphens, or underscores (max 80 chars).");
        }

        string baseUrl = ValidateAndNormalizeCloudBaseUrl(cloudBaseUrl);
        string queryParam = trimmed.StartsWith("shop-", StringComparison.OrdinalIgnoreCase) ? "shopId" : "slug";
        return new Uri($"{baseUrl}/api/v1/public/license-status?{queryParam}={Uri.EscapeDataString(trimmed)}");
    }

    public static ShopActivationSnapshot EvaluateSnapshot(PersistedLicenseState? state, DateTimeOffset now)
    {
        if (state is null)
        {
            return new ShopActivationSnapshot(
                IsActivated: false,
                Status: "unlicensed",
                AllowsOperation: true,
                Source: "none",
                ShopId: string.Empty,
                ShopSlug: string.Empty,
                ShopName: string.Empty,
                PlanCode: "local",
                PlanName: "Local Unactivated",
                ExpiresAtIso: string.Empty,
                DaysRemaining: 0,
                GraceDays: 0,
                MaxCounters: 1,
                MaxPrinters: 0,
                Features: [],
                LicenseId: null,
                TrustedPublicKeySpkiBase64: null,
                CloudBaseUrl: DefaultCloudBaseUrl,
                LastCheckedAtIso: null,
                Message: "No shop license activated yet. Activate via Cloud Shop ID or paste an offline PSETU1 key.");
        }

        if (string.Equals(state.Source, "offline_token", StringComparison.Ordinal) &&
            !string.IsNullOrWhiteSpace(state.OfflineToken) &&
            !string.IsNullOrWhiteSpace(state.TrustedPublicKeySpkiBase64))
        {
            LicenseVerificationResult verify = SubscriptionLicenseService.VerifyToken(
                state.OfflineToken,
                state.TrustedPublicKeySpkiBase64,
                now);

            string statusCode = verify.Status switch
            {
                LicenseStatus.Valid when verify.DaysRemaining <= 7 => "expiring_soon",
                LicenseStatus.Valid => "active",
                LicenseStatus.InGracePeriod => "grace_period",
                LicenseStatus.Expired => "expired",
                LicenseStatus.NotYetValid => "not_yet_valid",
                _ => "invalid",
            };

            return new ShopActivationSnapshot(
                IsActivated: verify.Payload is not null,
                Status: statusCode,
                AllowsOperation: verify.AllowsOperation,
                Source: "offline_token",
                ShopId: verify.Payload?.ShopId ?? state.ShopId,
                ShopSlug: verify.Payload?.ShopSlug ?? state.ShopSlug,
                ShopName: verify.Payload?.ShopName ?? state.ShopName,
                PlanCode: verify.Payload?.PlanCode ?? state.PlanCode,
                PlanName: verify.Payload?.PlanName ?? state.PlanName,
                ExpiresAtIso: state.ExpiresAtIso,
                DaysRemaining: verify.DaysRemaining,
                GraceDays: verify.Payload?.GraceDays ?? state.GraceDays,
                MaxCounters: verify.Payload?.MaxCounters ?? state.MaxCounters,
                MaxPrinters: verify.Payload?.MaxPrinters ?? state.MaxPrinters,
                Features: verify.Payload?.Features ?? state.Features,
                LicenseId: verify.Payload?.LicenseId ?? state.LicenseId,
                TrustedPublicKeySpkiBase64: state.TrustedPublicKeySpkiBase64,
                CloudBaseUrl: state.CloudBaseUrl ?? DefaultCloudBaseUrl,
                LastCheckedAtIso: state.LastCheckedAtIso,
                Message: verify.Message);
        }

        // Cached cloud status re-evaluated against current clock so expiry works offline too.
        long daysLeft = ComputeDaysRemaining(state.ExpiresAtIso, now);
        string cloudStatus;
        bool allows;
        string msg;

        if (state.Suspended)
        {
            cloudStatus = "suspended";
            allows = false;
            msg = $"Shop '{state.ShopName}' is suspended by Super Admin. Contact support to reactivate.";
        }
        else if (daysLeft > 7)
        {
            cloudStatus = "active";
            allows = true;
            msg = $"Active via Cloud Sync ({state.PlanCode}, {daysLeft} day(s) remaining).";
        }
        else if (daysLeft >= 0)
        {
            cloudStatus = "expiring_soon";
            allows = true;
            msg = $"Expiring soon ({daysLeft} day(s) left). Renew before {state.ExpiresAtIso}.";
        }
        else if (daysLeft >= -Math.Max(0, state.GraceDays))
        {
            cloudStatus = "grace_period";
            allows = true;
            long graceLeft = state.GraceDays + daysLeft;
            msg = $"Expired on {state.ExpiresAtIso}; grace period active ({Math.Max(0, graceLeft)} day(s) left).";
        }
        else
        {
            cloudStatus = "expired";
            allows = false;
            msg = $"Subscription expired on {state.ExpiresAtIso}. Renew in Super Admin and click Refresh from Cloud.";
        }

        return new ShopActivationSnapshot(
            IsActivated: true,
            Status: cloudStatus,
            AllowsOperation: allows,
            Source: "cloud_status",
            ShopId: state.ShopId,
            ShopSlug: state.ShopSlug,
            ShopName: state.ShopName,
            PlanCode: state.PlanCode,
            PlanName: state.PlanName,
            ExpiresAtIso: state.ExpiresAtIso,
            DaysRemaining: Math.Max(0, daysLeft),
            GraceDays: state.GraceDays,
            MaxCounters: state.MaxCounters,
            MaxPrinters: state.MaxPrinters,
            Features: state.Features,
            LicenseId: state.LicenseId,
            TrustedPublicKeySpkiBase64: state.TrustedPublicKeySpkiBase64,
            CloudBaseUrl: state.CloudBaseUrl ?? DefaultCloudBaseUrl,
            LastCheckedAtIso: state.LastCheckedAtIso,
            Message: msg);
    }

    private static long ComputeDaysRemaining(string expiresAtIso, DateTimeOffset now)
    {
        if (!DateTimeOffset.TryParse($"{expiresAtIso}T23:59:59.999Z", CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out DateTimeOffset expiresAt))
        {
            return -9999;
        }
        return (long)Math.Ceiling((expiresAt - now).TotalDays);
    }

    private async Task<PersistedLicenseState?> ReadFromDiskInternalAsync(CancellationToken cancellationToken)
    {
        if (!File.Exists(_licensePath))
        {
            return null;
        }
        try
        {
            string raw = await File.ReadAllTextAsync(_licensePath, cancellationToken).ConfigureAwait(false);
            return JsonSerializer.Deserialize<PersistedLicenseState>(raw, JsonOptions);
        }
        catch (Exception ex) when (ex is JsonException or IOException)
        {
            return null;
        }
    }

    private async Task WriteAtomicInternalAsync(PersistedLicenseState state, CancellationToken cancellationToken)
    {
        string directory = Path.GetDirectoryName(_licensePath)!;
        Directory.CreateDirectory(directory);
        string tempPath = Path.Combine(directory, $".{Path.GetFileName(_licensePath)}.{Guid.NewGuid():N}.tmp");
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(state, JsonOptions);

        try
        {
            await using (FileStream fs = new(
                tempPath,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                bufferSize: 4096,
                useAsync: true))
            {
                await fs.WriteAsync(payload, cancellationToken).ConfigureAwait(false);
                await fs.FlushAsync(cancellationToken).ConfigureAwait(false);
                fs.Flush(flushToDisk: true);
            }

            File.Move(tempPath, _licensePath, overwrite: true);
        }
        catch
        {
            if (File.Exists(tempPath))
            {
                try { File.Delete(tempPath); } catch { /* ignore cleanup failure */ }
            }
            throw;
        }
    }

    public void Dispose() => _gate.Dispose();

    [GeneratedRegex("^[a-zA-Z0-9_-]{1,80}$")]
    private static partial Regex IdentifierRegex();

    public sealed record PersistedLicenseState(
        string Source,
        string? OfflineToken,
        string? TrustedPublicKeySpkiBase64,
        string? CloudBaseUrl,
        string ShopId,
        string ShopSlug,
        string ShopName,
        string PlanCode,
        string PlanName,
        string ExpiresAtIso,
        int GraceDays,
        int MaxCounters,
        int MaxPrinters,
        IReadOnlyList<string> Features,
        string? LicenseId,
        bool Suspended,
        string LastCheckedAtIso);
}
