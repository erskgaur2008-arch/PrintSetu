using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Data;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Entities;

namespace PrintSetu.LocalService.Security;

public static class StaffRoles
{
    public const string Admin = "admin";
    public const string Counter = "counter";
    public const string ReadOnly = "readonly";

    public static readonly IReadOnlySet<string> ValidRoles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        Admin,
        Counter,
        ReadOnly,
    };
}

public sealed record AuthenticatedDevice(
    string DeviceId,
    string ShopId,
    string? CounterId,
    string DeviceName,
    string RoleCode);

/// <summary>
/// Manages one-time device pairing codes, hashed staff bearer tokens, revocation checks,
/// and short-lived HMAC-signed upload tokens binding uploaded documents to their originating session.
/// </summary>
public sealed class PairingAndTokenService
{
    private const string PairingAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Excludes 0/O/1/I
    private const int PairingCodeLength = 8;
    private const int MaxFailedRedeemAttempts = 5;
    private const int DefaultDeviceTokenTtlDays = 30;

    private readonly byte[] _uploadSigningKey = RandomNumberGenerator.GetBytes(32);
    private readonly Lock _pairingLock = new();
    private readonly Dictionary<string, PendingPairingCode> _pendingCodes = new(StringComparer.Ordinal);
    private readonly TimeProvider _timeProvider;
    private int _consecutiveFailedRedeems;
    private long _lockoutUntilMs;

    public PairingAndTokenService(TimeProvider? timeProvider = null)
    {
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    public PairingCodeResponse CreatePairingCode(CreatePairingCodeRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (string.IsNullOrWhiteSpace(request.ShopId))
        {
            throw new ArgumentException("ShopId is required.", nameof(request));
        }

        string role = request.RoleCode.Trim().ToLowerInvariant();
        if (!StaffRoles.ValidRoles.Contains(role))
        {
            throw new ArgumentException($"Invalid role '{request.RoleCode}'. Allowed: admin, counter, readonly.", nameof(request));
        }

        int ttlMinutes = Math.Clamp(request.TtlMinutes, 1, 30);
        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        long expiresAtMs = nowMs + (ttlMinutes * 60_000L);

        char[] chars = new char[PairingCodeLength];
        for (int i = 0; i < chars.Length; i++)
        {
            chars[i] = PairingAlphabet[RandomNumberGenerator.GetInt32(PairingAlphabet.Length)];
        }

        string code = new(chars);
        string codeHash = HashSha256Hex(code);

        lock (_pairingLock)
        {
            PurgeExpiredCodesUnlocked(nowMs);
            _pendingCodes[codeHash] = new PendingPairingCode(
                CodeHash: codeHash,
                ShopId: request.ShopId,
                RoleCode: role,
                CounterId: request.CounterId,
                ExpiresAtMs: expiresAtMs);
        }

        return new PairingCodeResponse(code, request.ShopId, role, request.CounterId, expiresAtMs);
    }

    public async Task<(bool Ok, PairDeviceResponse? Response, ApiError? Error)> RedeemPairingCodeAsync(
        PrintSetuDbContext db,
        AuditLogger audit,
        PairDeviceRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(audit);
        ArgumentNullException.ThrowIfNull(request);

        if (string.IsNullOrWhiteSpace(request.PairingCode) || string.IsNullOrWhiteSpace(request.DeviceName))
        {
            return (false, null, new ApiError("invalid_request", "Pairing code and device name are required."));
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        string candidateHash = HashSha256Hex(request.PairingCode.Trim().ToUpperInvariant());

        PendingPairingCode? matched = null;
        lock (_pairingLock)
        {
            PurgeExpiredCodesUnlocked(nowMs);

            if (_lockoutUntilMs > nowMs)
            {
                return (false, null, new ApiError("pairing_locked", "Too many failed pairing attempts. Try again shortly."));
            }

            foreach (var (storedHash, entry) in _pendingCodes)
            {
                if (FixedTimeHexEquals(storedHash, candidateHash))
                {
                    matched = entry;
                    _pendingCodes.Remove(storedHash); // Single-use: consume immediately.
                    _consecutiveFailedRedeems = 0;
                    break;
                }
            }

            if (matched is null)
            {
                _consecutiveFailedRedeems++;
                if (_consecutiveFailedRedeems >= MaxFailedRedeemAttempts)
                {
                    _lockoutUntilMs = nowMs + (5 * 60_000L);
                    _consecutiveFailedRedeems = 0;
                }
            }
        }

        if (matched is null)
        {
            return (false, null, new ApiError("invalid_pairing_code", "Pairing code is invalid, expired, or already used."));
        }

        bool shopExists = await db.Shops
            .AnyAsync(s => s.Id == matched.ShopId && s.IsActive, cancellationToken)
            .ConfigureAwait(false);
        if (!shopExists)
        {
            return (false, null, new ApiError("shop_not_found", "Target shop is not active."));
        }

        string deviceId = Guid.NewGuid().ToString("N");
        string plaintextToken = GenerateBase64UrlToken(32);
        string tokenHash = HashSha256Hex(plaintextToken);
        long expiresAtMs = nowMs + (DefaultDeviceTokenTtlDays * 86_400_000L);

        DevicePairing pairing = new()
        {
            Id = deviceId,
            ShopId = matched.ShopId,
            CounterId = matched.CounterId,
            DeviceName = request.DeviceName.Trim(),
            RoleCode = matched.RoleCode,
            CertFingerprintSha256 = (request.CertFingerprintSha256 ?? string.Empty).Trim(),
            TokenHash = tokenHash,
            PairedAtMs = nowMs,
            ExpiresAtMs = expiresAtMs,
        };

        db.DevicePairings.Add(pairing);
        audit.Add(matched.ShopId, "device", deviceId, "device_paired", "device_pairing", deviceId, new Dictionary<string, object?>
        {
            ["deviceName"] = pairing.DeviceName,
            ["roleCode"] = pairing.RoleCode,
            ["counterId"] = pairing.CounterId,
        });
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return (true, new PairDeviceResponse(deviceId, matched.ShopId, matched.CounterId, matched.RoleCode, plaintextToken, expiresAtMs), null);
    }

    public async Task<AuthenticatedDevice?> AuthenticateStaffTokenAsync(
        PrintSetuDbContext db,
        string? rawBearerToken,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(rawBearerToken))
        {
            return null;
        }

        string tokenHash = HashSha256Hex(rawBearerToken.Trim());
        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

        DevicePairing? pairing = await db.DevicePairings
            .AsNoTracking()
            .FirstOrDefaultAsync(d => d.TokenHash == tokenHash, cancellationToken)
            .ConfigureAwait(false);

        if (pairing is null || pairing.RevokedAtMs.HasValue || pairing.ExpiresAtMs <= nowMs)
        {
            return null;
        }

        if (!FixedTimeHexEquals(pairing.TokenHash, tokenHash))
        {
            return null;
        }

        return new AuthenticatedDevice(
            pairing.Id,
            pairing.ShopId,
            pairing.CounterId,
            pairing.DeviceName,
            pairing.RoleCode);
    }

    public (string Token, long ExpiresAtMs) IssueUploadToken(string shopId, string documentId, int ttlMinutes = 30)
    {
        long expiresAtMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds() + (Math.Clamp(ttlMinutes, 1, 120) * 60_000L);
        string payload = $"{shopId}|{documentId}|{expiresAtMs}";
        string sig = ComputeHmacBase64Url(payload);
        string encodedPayload = ToBase64Url(Encoding.UTF8.GetBytes(payload));
        return ($"{encodedPayload}.{sig}", expiresAtMs);
    }

    public bool ValidateUploadToken(string? token, string expectedShopId, string expectedDocumentId)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            return false;
        }

        string[] parts = token.Split('.');
        if (parts.Length != 2)
        {
            return false;
        }

        string payload;
        try
        {
            payload = Encoding.UTF8.GetString(FromBase64Url(parts[0]));
        }
        catch (FormatException)
        {
            return false;
        }

        string expectedSig = ComputeHmacBase64Url(payload);
        if (!FixedTimeStringEquals(expectedSig, parts[1]))
        {
            return false;
        }

        string[] fields = payload.Split('|');
        if (fields.Length != 3 || !long.TryParse(fields[2], out long expiresAtMs))
        {
            return false;
        }

        long nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        return expiresAtMs > nowMs &&
               string.Equals(fields[0], expectedShopId, StringComparison.Ordinal) &&
               string.Equals(fields[1], expectedDocumentId, StringComparison.Ordinal);
    }

    public static bool FixedTimeHexEquals(string a, string b) => FixedTimeStringEquals(a, b);

    public static bool FixedTimeStringEquals(string a, string b)
    {
        byte[] ba = Encoding.UTF8.GetBytes(a);
        byte[] bb = Encoding.UTF8.GetBytes(b);
        return CryptographicOperations.FixedTimeEquals(ba, bb);
    }

    public static string HashSha256Hex(string input) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    private string ComputeHmacBase64Url(string payload)
    {
        byte[] mac = HMACSHA256.HashData(_uploadSigningKey, Encoding.UTF8.GetBytes(payload));
        return ToBase64Url(mac);
    }

    private void PurgeExpiredCodesUnlocked(long nowMs)
    {
        List<string> expired = [];
        foreach (var (key, entry) in _pendingCodes)
        {
            if (entry.ExpiresAtMs <= nowMs)
            {
                expired.Add(key);
            }
        }

        foreach (string key in expired)
        {
            _pendingCodes.Remove(key);
        }
    }

    private static string GenerateBase64UrlToken(int byteCount) =>
        ToBase64Url(RandomNumberGenerator.GetBytes(byteCount));

    private static string ToBase64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=');

    private static byte[] FromBase64Url(string input)
    {
        string padded = input.Replace('-', '+').Replace('_', '/');
        int mod = padded.Length % 4;
        if (mod == 2)
        {
            padded += "==";
        }
        else if (mod == 3)
        {
            padded += "=";
        }

        return Convert.FromBase64String(padded);
    }

    private sealed record PendingPairingCode(
        string CodeHash,
        string ShopId,
        string RoleCode,
        string? CounterId,
        long ExpiresAtMs);
}
