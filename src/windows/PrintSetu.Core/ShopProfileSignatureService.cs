using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Signs and verifies portable offline public shop-profile envelopes using ECDSA P-256 (SHA-256).
/// Contains ONLY public shop profile fields — never credentials, token hashes, or internal paths.
/// </summary>
public sealed class ShopProfileSignatureService : IDisposable
{
    public const string ExpectedFormat = "printsetu-shop-profile-v1";
    public const string ExpectedAlgorithm = "ECDSA-P256-SHA256";

    private static readonly JsonSerializerOptions CanonicalJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = false,
    };

    private readonly ECDsa _signingKey;
    private readonly string _keyId;
    private readonly string _publicKeySpkiBase64;

    public ShopProfileSignatureService()
    {
        _signingKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        byte[] spki = _signingKey.ExportSubjectPublicKeyInfo();
        _publicKeySpkiBase64 = Convert.ToBase64String(spki);
        _keyId = Convert.ToHexStringLower(SHA256.HashData(spki))[..16];
    }

    public string KeyId => _keyId;

    public string PublicKeySpkiBase64 => _publicKeySpkiBase64;

    public SignedShopProfileEnvelope Sign(ShopProfilePayload payload)
    {
        ArgumentNullException.ThrowIfNull(payload);

        string canonical = JsonSerializer.Serialize(payload, CanonicalJsonOptions);
        byte[] bytes = Encoding.UTF8.GetBytes(canonical);
        byte[] signature = _signingKey.SignData(bytes, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);

        return new SignedShopProfileEnvelope(
            Format: ExpectedFormat,
            Algorithm: ExpectedAlgorithm,
            KeyId: _keyId,
            PublicKeySpkiBase64: _publicKeySpkiBase64,
            CanonicalPayloadJson: canonical,
            SignatureBase64: Convert.ToBase64String(signature));
    }

    public static (bool IsValid, ShopProfilePayload? Payload, string? ErrorCode, string? ErrorMessage) Verify(
        SignedShopProfileEnvelope envelope)
    {
        ArgumentNullException.ThrowIfNull(envelope);

        if (!string.Equals(envelope.Format, ExpectedFormat, StringComparison.Ordinal))
        {
            return (false, null, "invalid_format", $"Unsupported envelope format '{envelope.Format}'.");
        }

        if (!string.Equals(envelope.Algorithm, ExpectedAlgorithm, StringComparison.Ordinal))
        {
            return (false, null, "unsupported_algorithm", $"Unsupported signing algorithm '{envelope.Algorithm}'.");
        }

        if (string.IsNullOrWhiteSpace(envelope.PublicKeySpkiBase64) ||
            string.IsNullOrWhiteSpace(envelope.CanonicalPayloadJson) ||
            string.IsNullOrWhiteSpace(envelope.SignatureBase64))
        {
            return (false, null, "incomplete_envelope", "Envelope is missing public key, payload, or signature.");
        }

        byte[] spki;
        byte[] signature;
        try
        {
            spki = Convert.FromBase64String(envelope.PublicKeySpkiBase64);
            signature = Convert.FromBase64String(envelope.SignatureBase64);
        }
        catch (FormatException)
        {
            return (false, null, "invalid_base64", "Public key or signature is not valid base64.");
        }

        string expectedKeyId = Convert.ToHexStringLower(SHA256.HashData(spki))[..16];
        if (!string.Equals(envelope.KeyId, expectedKeyId, StringComparison.OrdinalIgnoreCase))
        {
            return (false, null, "key_id_mismatch", "Envelope keyId does not match the embedded public key.");
        }

        bool verified;
        try
        {
            using ECDsa verifier = ECDsa.Create();
            verifier.ImportSubjectPublicKeyInfo(spki, out _);
            byte[] payloadBytes = Encoding.UTF8.GetBytes(envelope.CanonicalPayloadJson);
            verified = verifier.VerifyData(
                payloadBytes,
                signature,
                HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
        catch (CryptographicException)
        {
            return (false, null, "invalid_key_or_signature", "Public key or signature format is invalid.");
        }

        if (!verified)
        {
            return (false, null, "signature_invalid", "Signed shop profile signature verification failed.");
        }

        ShopProfilePayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<ShopProfilePayload>(envelope.CanonicalPayloadJson, CanonicalJsonOptions);
        }
        catch (JsonException)
        {
            return (false, null, "invalid_payload_json", "Canonical payload JSON could not be parsed.");
        }

        if (payload is null || string.IsNullOrWhiteSpace(payload.Slug) || string.IsNullOrWhiteSpace(payload.Name))
        {
            return (false, null, "invalid_payload", "Shop slug and name are required.");
        }

        return (true, payload, null, null);
    }

    public void Dispose()
    {
        _signingKey.Dispose();
    }
}
