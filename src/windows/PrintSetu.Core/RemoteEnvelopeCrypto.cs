using System.Security.Cryptography;
using System.Text;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// End-to-end encryption for remote relay envelopes (ADR 0011):
/// Ephemeral sender ECDH P-256 + HKDF-SHA256 + AES-256-GCM with AAD binding
/// (envelopeId | shopId | timestampMs | nonce).
/// </summary>
public static class RemoteEnvelopeCrypto
{
    public const string ExpectedFormat = "printsetu-remote-e2ee-v1";
    private const int KeyLength = 32; // AES-256
    private const int NonceLength = 12;
    private const int TagLength = 16;
    private static readonly byte[] HkdfInfo = "printsetu-remote-v1"u8.ToArray();

    public static RemoteRelayEnvelope Encrypt(
        string shopId,
        string envelopeId,
        ReadOnlySpan<byte> recipientPublicKeySpki,
        ReadOnlySpan<byte> plaintext,
        TimeProvider? timeProvider = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(shopId);
        ArgumentException.ThrowIfNullOrWhiteSpace(envelopeId);

        long timestampMs = (timeProvider ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
        byte[] nonce = RandomNumberGenerator.GetBytes(NonceLength);
        string nonceB64 = Convert.ToBase64String(nonce);

        using ECDiffieHellman senderEphemeral = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        using ECDiffieHellman recipientPublic = ECDiffieHellman.Create();
        recipientPublic.ImportSubjectPublicKeyInfo(recipientPublicKeySpki, out _);

        byte[] sharedSecret = senderEphemeral.DeriveRawSecretAgreement(recipientPublic.PublicKey);
        byte[] key = HKDF.DeriveKey(HashAlgorithmName.SHA256, sharedSecret, KeyLength, salt: nonce, info: HkdfInfo);
        byte[] aad = BuildAad(envelopeId, shopId, timestampMs, nonceB64);

        byte[] ciphertext = new byte[plaintext.Length];
        byte[] tag = new byte[TagLength];

        try
        {
            using AesGcm aes = new(key, TagLength);
            aes.Encrypt(nonce, plaintext, ciphertext, tag, associatedData: aad);

            return new RemoteRelayEnvelope(
                Format: ExpectedFormat,
                EnvelopeId: envelopeId,
                ShopId: shopId,
                TimestampMs: timestampMs,
                NonceBase64: nonceB64,
                EphemeralSenderPublicKeySpkiBase64: Convert.ToBase64String(senderEphemeral.ExportSubjectPublicKeyInfo()),
                TagBase64: Convert.ToBase64String(tag),
                CiphertextBase64: Convert.ToBase64String(ciphertext));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(sharedSecret);
            CryptographicOperations.ZeroMemory(key);
        }
    }

    public static (bool Ok, byte[]? Plaintext, string? ErrorCode, string? ErrorMessage) Decrypt(
        RemoteRelayEnvelope envelope,
        ECDiffieHellman recipientPrivateKey,
        string expectedShopId,
        int maxClockSkewSeconds = 300,
        TimeProvider? timeProvider = null)
    {
        ArgumentNullException.ThrowIfNull(envelope);
        ArgumentNullException.ThrowIfNull(recipientPrivateKey);

        if (!string.Equals(envelope.Format, ExpectedFormat, StringComparison.Ordinal))
        {
            return (false, null, "invalid_format", $"Unsupported remote envelope format '{envelope.Format}'.");
        }

        if (!string.Equals(envelope.ShopId, expectedShopId, StringComparison.Ordinal))
        {
            return (false, null, "shop_mismatch", "Envelope target shopId does not match this print server.");
        }

        long nowMs = (timeProvider ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
        long skewMs = Math.Abs(nowMs - envelope.TimestampMs);
        if (skewMs > Math.Max(30, maxClockSkewSeconds) * 1000L)
        {
            return (false, null, "envelope_expired", "Envelope timestamp is outside the permitted clock-skew window.");
        }

        byte[] nonce;
        byte[] senderSpki;
        byte[] tag;
        byte[] ciphertext;
        try
        {
            nonce = Convert.FromBase64String(envelope.NonceBase64);
            senderSpki = Convert.FromBase64String(envelope.EphemeralSenderPublicKeySpkiBase64);
            tag = Convert.FromBase64String(envelope.TagBase64);
            ciphertext = Convert.FromBase64String(envelope.CiphertextBase64);
        }
        catch (FormatException)
        {
            return (false, null, "invalid_base64", "Envelope contains invalid base64 fields.");
        }

        if (nonce.Length != NonceLength || tag.Length != TagLength)
        {
            return (false, null, "invalid_crypto_params", "Envelope nonce or tag length is invalid.");
        }

        byte[]? sharedSecret = null;
        byte[]? key = null;
        byte[] plaintext = new byte[ciphertext.Length];

        try
        {
            using ECDiffieHellman senderPublic = ECDiffieHellman.Create();
            senderPublic.ImportSubjectPublicKeyInfo(senderSpki, out _);

            sharedSecret = recipientPrivateKey.DeriveRawSecretAgreement(senderPublic.PublicKey);
            key = HKDF.DeriveKey(HashAlgorithmName.SHA256, sharedSecret, KeyLength, salt: nonce, info: HkdfInfo);
            byte[] aad = BuildAad(envelope.EnvelopeId, envelope.ShopId, envelope.TimestampMs, envelope.NonceBase64);

            using AesGcm aes = new(key, TagLength);
            aes.Decrypt(nonce, ciphertext, tag, plaintext, associatedData: aad);
            return (true, plaintext, null, null);
        }
        catch (AuthenticationTagMismatchException)
        {
            CryptographicOperations.ZeroMemory(plaintext);
            return (false, null, "decryption_failed", "Envelope authentication failed: tampered ciphertext or metadata.");
        }
        catch (CryptographicException)
        {
            CryptographicOperations.ZeroMemory(plaintext);
            return (false, null, "invalid_sender_key", "Envelope ephemeral sender public key is invalid.");
        }
        finally
        {
            if (sharedSecret is not null)
            {
                CryptographicOperations.ZeroMemory(sharedSecret);
            }

            if (key is not null)
            {
                CryptographicOperations.ZeroMemory(key);
            }
        }
    }

    public static ValidationResult ValidateRelaySettings(RemoteRelaySettings settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        Dictionary<string, string> errors = new(StringComparer.OrdinalIgnoreCase);

        if (settings.Enabled)
        {
            if (string.IsNullOrWhiteSpace(settings.RelayWebSocketUrl) ||
                !Uri.TryCreate(settings.RelayWebSocketUrl, UriKind.Absolute, out Uri? uri))
            {
                errors["relayWebSocketUrl"] = "A valid absolute wss:// relay URL is required when remote access is enabled.";
            }
            else if (!string.Equals(uri.Scheme, "wss", StringComparison.OrdinalIgnoreCase))
            {
                errors["relayWebSocketUrl"] = "Only encrypted outbound wss:// relay connections are permitted (ws:// and http:// are forbidden).";
            }
        }

        if (settings.MaxClockSkewSeconds is < 30 or > 900)
        {
            errors["maxClockSkewSeconds"] = "Clock skew window must be between 30 and 900 seconds.";
        }

        if (settings.MaxEnvelopeBytes is < 1024 or > 250 * 1024 * 1024)
        {
            errors["maxEnvelopeBytes"] = "Max envelope size must be between 1 KiB and 250 MiB.";
        }

        return errors.Count == 0 ? ValidationResult.Success : ValidationResult.Failed(errors);
    }

    private static byte[] BuildAad(string envelopeId, string shopId, long timestampMs, string nonceB64) =>
        Encoding.UTF8.GetBytes($"{ExpectedFormat}|{envelopeId}|{shopId}|{timestampMs}|{nonceB64}");
}
