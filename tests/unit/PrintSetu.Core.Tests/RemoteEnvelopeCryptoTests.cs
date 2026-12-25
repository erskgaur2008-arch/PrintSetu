using System.Security.Cryptography;
using System.Text;
using PrintSetu.Contracts;

namespace PrintSetu.Core.Tests;

public sealed class RemoteEnvelopeCryptoTests
{
    [Fact]
    public void EncryptAndDecrypt_RoundTripsEndToEndPayload()
    {
        FixedTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 10, 0, 0, TimeSpan.Zero));
        using ECDiffieHellman shopKey = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        byte[] shopPublicSpki = shopKey.ExportSubjectPublicKeyInfo();
        byte[] plaintext = Encoding.UTF8.GetBytes("{\"job\":\"sensitive-pdf-metadata\",\"pages\":7}");

        RemoteRelayEnvelope envelope = RemoteEnvelopeCrypto.Encrypt("shop-1", "env-123", shopPublicSpki, plaintext, clock);

        Assert.Equal(RemoteEnvelopeCrypto.ExpectedFormat, envelope.Format);
        Assert.DoesNotContain("sensitive-pdf-metadata", envelope.CiphertextBase64, StringComparison.Ordinal);

        var (ok, decrypted, errCode, _) = RemoteEnvelopeCrypto.Decrypt(envelope, shopKey, "shop-1", maxClockSkewSeconds: 300, clock);
        Assert.True(ok);
        Assert.Null(errCode);
        Assert.Equal(plaintext, decrypted);
    }

    [Fact]
    public void Decrypt_RejectsWrongShopKeyTamperedCiphertextAadSwapAndExpiredEnvelope()
    {
        FixedTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 10, 0, 0, TimeSpan.Zero));
        using ECDiffieHellman shopKey = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        using ECDiffieHellman wrongKey = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);

        RemoteRelayEnvelope envelope = RemoteEnvelopeCrypto.Encrypt(
            "shop-1", "env-456", shopKey.ExportSubjectPublicKeyInfo(), "secret"u8, clock);

        // Wrong private key (e.g., compromised relay or another shop) cannot decrypt.
        Assert.False(RemoteEnvelopeCrypto.Decrypt(envelope, wrongKey, "shop-1", 300, clock).Ok);

        // Shop routing mismatch rejected before crypto.
        var shopMismatch = RemoteEnvelopeCrypto.Decrypt(envelope, shopKey, "shop-2", 300, clock);
        Assert.False(shopMismatch.Ok);
        Assert.Equal("shop_mismatch", shopMismatch.ErrorCode);

        // Metadata/AAD swap rejected (changing envelopeId breaks GCM tag).
        RemoteRelayEnvelope swappedAad = envelope with { EnvelopeId = "env-other" };
        var aadFail = RemoteEnvelopeCrypto.Decrypt(swappedAad, shopKey, "shop-1", 300, clock);
        Assert.False(aadFail.Ok);
        Assert.Equal("decryption_failed", aadFail.ErrorCode);

        // 1-bit ciphertext tamper rejected.
        byte[] cipher = Convert.FromBase64String(envelope.CiphertextBase64);
        cipher[0] ^= 0x01;
        RemoteRelayEnvelope tampered = envelope with { CiphertextBase64 = Convert.ToBase64String(cipher) };
        Assert.False(RemoteEnvelopeCrypto.Decrypt(tampered, shopKey, "shop-1", 300, clock).Ok);

        // Expired envelope rejected (replay protection).
        clock.Advance(TimeSpan.FromMinutes(10));
        var expired = RemoteEnvelopeCrypto.Decrypt(envelope, shopKey, "shop-1", 300, clock);
        Assert.False(expired.Ok);
        Assert.Equal("envelope_expired", expired.ErrorCode);
    }

    [Theory]
    [InlineData("ws://relay.printsetu.in/ws")]
    [InlineData("http://relay.printsetu.in")]
    [InlineData("https://relay.printsetu.in")]
    [InlineData("")]
    public void ValidateRelaySettings_RejectsUnencryptedOrNonWssUrlsWhenEnabled(string url)
    {
        RemoteRelaySettings settings = new(Enabled: true, RelayWebSocketUrl: url);
        ValidationResult result = RemoteEnvelopeCrypto.ValidateRelaySettings(settings);
        Assert.False(result.IsValid);
        Assert.Contains("relayWebSocketUrl", result.Errors.Keys);
    }

    [Fact]
    public void ValidateRelaySettings_AllowsDisabledOrEncryptedWssUrl()
    {
        Assert.True(RemoteEnvelopeCrypto.ValidateRelaySettings(new RemoteRelaySettings()).IsValid);
        Assert.True(RemoteEnvelopeCrypto.ValidateRelaySettings(
            new RemoteRelaySettings(Enabled: true, RelayWebSocketUrl: "wss://relay.printsetu.in/v1")).IsValid);
    }

    private sealed class FixedTimeProvider(DateTimeOffset startUtc) : TimeProvider
    {
        private DateTimeOffset _now = startUtc;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now = _now.Add(delta);
    }
}
