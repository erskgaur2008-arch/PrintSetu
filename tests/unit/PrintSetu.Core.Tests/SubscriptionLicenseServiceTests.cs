using System.Security.Cryptography;
using PrintSetu.Core;
using Xunit;

namespace PrintSetu.Core.Tests;

public sealed class SubscriptionLicenseServiceTests
{
    private static SubscriptionLicensePayload BuildPayload(DateTimeOffset issued, DateTimeOffset expires, int graceDays = 5) =>
        new(
            Version: 1,
            LicenseId: "lic-001",
            ShopId: "shop-001",
            ShopSlug: "sharma-prints",
            ShopName: "Sharma Digital Prints",
            PlanCode: "pro",
            PlanName: "Pro",
            MaxCounters: 3,
            MaxPrinters: 8,
            Features: ["customer_qr", "passport_ai", "id_card", "pdf_editor", "scan_mode", "resume_maker"],
            IssuedAtMs: issued.ToUnixTimeMilliseconds(),
            ExpiresAtMs: expires.ToUnixTimeMilliseconds(),
            GraceDays: graceDays,
            IssuerKeyId: string.Empty);

    [Fact]
    public void SignAndVerify_ActiveLicense_ReturnsValidAndRemainingDays()
    {
        using ECDsa key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string pubSpki = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
        DateTimeOffset now = DateTimeOffset.UtcNow;

        string token = SubscriptionLicenseService.SignToken(BuildPayload(now.AddDays(-1), now.AddDays(29)), key);
        LicenseVerificationResult result = SubscriptionLicenseService.VerifyToken(token, pubSpki, now);

        Assert.Equal(LicenseStatus.Valid, result.Status);
        Assert.True(result.AllowsOperation);
        Assert.Equal(29, result.DaysRemaining);
        Assert.Equal("sharma-prints", result.Payload?.ShopSlug);
    }

    [Fact]
    public void Verify_GracePeriodAndExpired_HandledAccurately()
    {
        using ECDsa key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string pubSpki = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
        DateTimeOffset issued = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
        DateTimeOffset expires = issued.AddDays(30);

        string token = SubscriptionLicenseService.SignToken(BuildPayload(issued, expires, graceDays: 5), key);

        LicenseVerificationResult grace = SubscriptionLicenseService.VerifyToken(token, pubSpki, expires.AddDays(2));
        Assert.Equal(LicenseStatus.InGracePeriod, grace.Status);
        Assert.True(grace.AllowsOperation);

        LicenseVerificationResult expired = SubscriptionLicenseService.VerifyToken(token, pubSpki, expires.AddDays(7));
        Assert.Equal(LicenseStatus.Expired, expired.Status);
        Assert.False(expired.AllowsOperation);
    }

    [Fact]
    public void Verify_TamperedPayloadOrUntrustedKey_IsRejected()
    {
        using ECDsa realKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using ECDsa attackerKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string realPubSpki = Convert.ToBase64String(realKey.ExportSubjectPublicKeyInfo());
        string attackerPubSpki = Convert.ToBase64String(attackerKey.ExportSubjectPublicKeyInfo());
        DateTimeOffset now = DateTimeOffset.UtcNow;

        string token = SubscriptionLicenseService.SignToken(BuildPayload(now.AddHours(-1), now.AddDays(30)), realKey);
        string[] parts = token.Split('.');

        // Flip a character inside the payload segment.
        char flipped = parts[1][4] == 'A' ? 'B' : 'A';
        string tamperedPayload = parts[1][..4] + flipped + parts[1][5..];
        string tamperedToken = $"{parts[0]}.{tamperedPayload}.{parts[2]}";

        LicenseVerificationResult tampered = SubscriptionLicenseService.VerifyToken(tamperedToken, realPubSpki, now);
        Assert.True(tampered.Status is LicenseStatus.InvalidSignature or LicenseStatus.InvalidFormat);
        Assert.False(tampered.AllowsOperation);

        LicenseVerificationResult wrongIssuer = SubscriptionLicenseService.VerifyToken(token, attackerPubSpki, now);
        Assert.Equal(LicenseStatus.UntrustedIssuer, wrongIssuer.Status);
        Assert.False(wrongIssuer.AllowsOperation);
    }
}
