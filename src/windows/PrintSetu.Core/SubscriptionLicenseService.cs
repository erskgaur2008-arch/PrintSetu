using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PrintSetu.Core;

public sealed record SubscriptionLicensePayload(
    int Version,
    string LicenseId,
    string ShopId,
    string ShopSlug,
    string ShopName,
    string PlanCode,
    string PlanName,
    int MaxCounters,
    int MaxPrinters,
    IReadOnlyList<string> Features,
    long IssuedAtMs,
    long ExpiresAtMs,
    int GraceDays,
    string IssuerKeyId);

public enum LicenseStatus
{
    Valid,
    InGracePeriod,
    Expired,
    NotYetValid,
    InvalidFormat,
    InvalidSignature,
    UntrustedIssuer,
}

public sealed record LicenseVerificationResult(
    LicenseStatus Status,
    SubscriptionLicensePayload? Payload,
    long DaysRemaining,
    string Message)
{
    public bool AllowsOperation => Status is LicenseStatus.Valid or LicenseStatus.InGracePeriod;
}

/// <summary>
/// Issues and verifies offline subscription license tokens ("PSETU1.&lt;payloadB64Url&gt;.&lt;sigB64Url&gt;")
/// signed with ECDSA P-256 (SHA-256, IEEE P1363 raw 64-byte signature) matching WebCrypto natively.
/// </summary>
public static class SubscriptionLicenseService
{
    public const string TokenPrefix = "PSETU1";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = false,
    };

    public static string ComputeKeyId(byte[] spkiPublicKeyBytes)
    {
        ArgumentNullException.ThrowIfNull(spkiPublicKeyBytes);
        return Convert.ToHexStringLower(SHA256.HashData(spkiPublicKeyBytes))[..16];
    }

    public static string SignToken(SubscriptionLicensePayload payload, ECDsa privateKey)
    {
        ArgumentNullException.ThrowIfNull(payload);
        ArgumentNullException.ThrowIfNull(privateKey);

        byte[] spki = privateKey.ExportSubjectPublicKeyInfo();
        SubscriptionLicensePayload canonicalPayload = payload with { IssuerKeyId = ComputeKeyId(spki) };

        string json = JsonSerializer.Serialize(canonicalPayload, JsonOptions);
        byte[] payloadBytes = Encoding.UTF8.GetBytes(json);
        byte[] signatureBytes = privateKey.SignData(
            payloadBytes,
            HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);

        return $"{TokenPrefix}.{Base64UrlEncode(payloadBytes)}.{Base64UrlEncode(signatureBytes)}";
    }

    public static LicenseVerificationResult VerifyToken(
        string token,
        string trustedPublicKeySpkiBase64,
        DateTimeOffset? nowOverride = null)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            return new LicenseVerificationResult(LicenseStatus.InvalidFormat, null, 0, "License token is empty.");
        }

        string[] parts = token.Trim().Split('.');
        if (parts.Length != 3 || !string.Equals(parts[0], TokenPrefix, StringComparison.Ordinal))
        {
            return new LicenseVerificationResult(
                LicenseStatus.InvalidFormat,
                null,
                0,
                $"License token must start with '{TokenPrefix}.' and have 3 segments.");
        }

        byte[] payloadBytes;
        byte[] signatureBytes;
        byte[] trustedSpki;
        try
        {
            payloadBytes = Base64UrlDecode(parts[1]);
            signatureBytes = Base64UrlDecode(parts[2]);
            trustedSpki = Convert.FromBase64String(trustedPublicKeySpkiBase64.Trim());
        }
        catch (FormatException)
        {
            return new LicenseVerificationResult(
                LicenseStatus.InvalidFormat,
                null,
                0,
                "License token or trusted public key contains invalid base64 encoding.");
        }

        SubscriptionLicensePayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<SubscriptionLicensePayload>(payloadBytes, JsonOptions);
        }
        catch (JsonException)
        {
            return new LicenseVerificationResult(
                LicenseStatus.InvalidFormat,
                null,
                0,
                "License payload JSON is malformed.");
        }

        if (payload is null || payload.Version != 1 || string.IsNullOrWhiteSpace(payload.ShopId) || payload.ExpiresAtMs <= 0)
        {
            return new LicenseVerificationResult(
                LicenseStatus.InvalidFormat,
                null,
                0,
                "License payload is missing required fields.");
        }

        string expectedKeyId = ComputeKeyId(trustedSpki);
        if (!string.Equals(payload.IssuerKeyId, expectedKeyId, StringComparison.OrdinalIgnoreCase))
        {
            return new LicenseVerificationResult(
                LicenseStatus.UntrustedIssuer,
                null,
                0,
                "License was not signed by the trusted Super Admin key.");
        }

        bool signatureOk;
        try
        {
            using ECDsa verifier = ECDsa.Create();
            verifier.ImportSubjectPublicKeyInfo(trustedSpki, out _);
            signatureOk = verifier.VerifyData(
                payloadBytes,
                signatureBytes,
                HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
        catch (CryptographicException)
        {
            signatureOk = false;
        }

        if (!signatureOk)
        {
            return new LicenseVerificationResult(
                LicenseStatus.InvalidSignature,
                null,
                0,
                "License cryptographic signature verification failed (token may be tampered).");
        }

        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;
        long nowMs = now.ToUnixTimeMilliseconds();

        if (nowMs + TimeSpan.FromMinutes(10).TotalMilliseconds < payload.IssuedAtMs)
        {
            return new LicenseVerificationResult(
                LicenseStatus.NotYetValid,
                payload,
                0,
                "System clock appears earlier than license issue timestamp.");
        }

        double msRemaining = payload.ExpiresAtMs - nowMs;
        long daysRemaining = (long)Math.Ceiling(msRemaining / TimeSpan.FromDays(1).TotalMilliseconds);

        if (nowMs <= payload.ExpiresAtMs)
        {
            return new LicenseVerificationResult(
                LicenseStatus.Valid,
                payload,
                Math.Max(0, daysRemaining),
                $"License active for '{payload.ShopName}' ({payload.PlanName}, {Math.Max(0, daysRemaining)} day(s) remaining).");
        }

        long graceDays = Math.Max(0, payload.GraceDays);
        long graceEndMs = payload.ExpiresAtMs + (graceDays * (long)TimeSpan.FromDays(1).TotalMilliseconds);
        if (nowMs <= graceEndMs)
        {
            long graceLeft = (long)Math.Ceiling((graceEndMs - nowMs) / TimeSpan.FromDays(1).TotalMilliseconds);
            return new LicenseVerificationResult(
                LicenseStatus.InGracePeriod,
                payload,
                0,
                $"Subscription expired; offline grace period active ({graceLeft} day(s) left to renew).");
        }

        return new LicenseVerificationResult(
            LicenseStatus.Expired,
            payload,
            0,
            $"Subscription expired for '{payload.ShopName}'. Renew plan to continue licensed features.");
    }

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] Base64UrlDecode(string input)
    {
        string padded = input.Replace('-', '+').Replace('_', '/');
        switch (padded.Length % 4)
        {
            case 2: padded += "=="; break;
            case 3: padded += "="; break;
        }
        return Convert.FromBase64String(padded);
    }
}
