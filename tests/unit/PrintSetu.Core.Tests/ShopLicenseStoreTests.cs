using System.Security.Cryptography;
using PrintSetu.Contracts;
using PrintSetu.Core;

namespace PrintSetu.Core.Tests;

public sealed class ShopLicenseStoreTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-lic-tests-{Guid.NewGuid():N}");

    [Fact]
    public async Task UnlicensedStore_AllowsLocalFirstOperation()
    {
        using ShopLicenseStore store = new(_tempDir);
        ShopActivationSnapshot snap = await store.LoadAndGetSnapshotAsync();

        Assert.False(snap.IsActivated);
        Assert.Equal("unlicensed", snap.Status);
        Assert.True(snap.AllowsOperation);
        Assert.Equal("none", snap.Source);
    }

    [Fact]
    public async Task OfflineActivation_PersistsAndTransitionsAcrossTime()
    {
        using ECDsa key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string pubSpki = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
        DateTimeOffset issued = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);
        DateTimeOffset expires = issued.AddDays(30);

        SubscriptionLicensePayload payload = new(
            Version: 1,
            LicenseId: "LIC-20261201-TEST-101",
            ShopId: "shop-abc123",
            ShopSlug: "sharma-prints",
            ShopName: "Sharma Digital Prints",
            PlanCode: "pro",
            PlanName: "Pro",
            MaxCounters: 3,
            MaxPrinters: 8,
            Features: ["customer_qr", "id_card", "pdf_editor"],
            IssuedAtMs: issued.ToUnixTimeMilliseconds(),
            ExpiresAtMs: expires.ToUnixTimeMilliseconds(),
            GraceDays: 5,
            IssuerKeyId: "ignored-canonicalized");

        string token = SubscriptionLicenseService.SignToken(payload, key);

        using (ShopLicenseStore store = new(_tempDir))
        {
            var (ok, snap, error) = await store.ActivateOfflineAsync(
                new ActivateOfflineLicenseRequest(token, pubSpki),
                nowOverride: issued.AddDays(10));

            Assert.True(ok);
            Assert.Null(error);
            Assert.True(snap.IsActivated);
            Assert.Equal("active", snap.Status);
            Assert.Equal("offline_token", snap.Source);
            Assert.Equal("shop-abc123", snap.ShopId);
            Assert.Equal(20, snap.DaysRemaining);
            Assert.True(File.Exists(store.LicenseFilePath));
        }

        // Fresh store instance loads from disk and dynamically evaluates future dates.
        using (ShopLicenseStore reloaded = new(_tempDir))
        {
            ShopActivationSnapshot expiring = await reloaded.LoadAndGetSnapshotAsync(expires.AddDays(-3));
            Assert.Equal("expiring_soon", expiring.Status);
            Assert.True(expiring.AllowsOperation);

            ShopActivationSnapshot grace = reloaded.GetSnapshot(expires.AddDays(2));
            Assert.Equal("grace_period", grace.Status);
            Assert.True(grace.AllowsOperation);

            ShopActivationSnapshot expired = reloaded.GetSnapshot(expires.AddDays(10));
            Assert.Equal("expired", expired.Status);
            Assert.False(expired.AllowsOperation);
        }
    }

    [Fact]
    public async Task InvalidOrUntrustedToken_DoesNotOverwriteExistingActivation()
    {
        using ECDsa trustedKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using ECDsa attackerKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string trustedPub = Convert.ToBase64String(trustedKey.ExportSubjectPublicKeyInfo());
        DateTimeOffset now = new(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);

        SubscriptionLicensePayload validPayload = new(
            1, "LIC-GOOD", "shop-good", "good-shop", "Good Shop", "basic", "Basic",
            1, 3, ["customer_qr"], now.AddDays(-1).ToUnixTimeMilliseconds(), now.AddDays(20).ToUnixTimeMilliseconds(), 5, "");
        string validToken = SubscriptionLicenseService.SignToken(validPayload, trustedKey);
        string badToken = SubscriptionLicenseService.SignToken(validPayload with { LicenseId = "LIC-BAD" }, attackerKey);

        using ShopLicenseStore store = new(_tempDir);
        var first = await store.ActivateOfflineAsync(new ActivateOfflineLicenseRequest(validToken, trustedPub), now);
        Assert.True(first.Ok);

        var second = await store.ActivateOfflineAsync(new ActivateOfflineLicenseRequest(badToken, trustedPub), now);
        Assert.False(second.Ok);
        Assert.Equal("invalid_license", second.Error?.Code);

        ShopActivationSnapshot stillGood = store.GetSnapshot(now);
        Assert.Equal("LIC-GOOD", stillGood.LicenseId);
        Assert.Equal("active", stillGood.Status);
    }

    [Fact]
    public async Task CloudStatus_HandlesSuspendedAndClearResetsToUnlicensed()
    {
        DateTimeOffset now = new(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
        CloudLicenseStatusPayload cloud = new(
            ShopId: "shop-999",
            Slug: "metro-xerox",
            Status: "suspended",
            AllowsOperation: false,
            PlanCode: "pro",
            ExpiresAtIso: "2027-01-25",
            GraceDays: 7,
            DaysRemaining: 30,
            MaxCounters: 3,
            MaxPrinters: 8,
            Features: ["customer_qr", "passport_ai"],
            CheckedAtIso: now.UtcDateTime.ToString("O", System.Globalization.CultureInfo.InvariantCulture));

        using ShopLicenseStore store = new(_tempDir);
        ShopActivationSnapshot snap = await store.ApplyCloudStatusAsync(ShopLicenseStore.DefaultCloudBaseUrl, cloud, now);
        Assert.True(snap.IsActivated);
        Assert.Equal("suspended", snap.Status);
        Assert.False(snap.AllowsOperation);
        Assert.Equal("cloud_status", snap.Source);

        ShopActivationSnapshot cleared = await store.ClearAsync();
        Assert.False(cleared.IsActivated);
        Assert.Equal("unlicensed", cleared.Status);
        Assert.False(File.Exists(store.LicenseFilePath));
    }

    [Fact]
    public void BuildCloudStatusUri_EnforcesHttpsAndDetectsShopIdVsSlug()
    {
        Uri byId = ShopLicenseStore.BuildCloudStatusUri(null, "shop-abc123");
        Assert.Contains("?shopId=shop-abc123", byId.ToString());

        Uri bySlug = ShopLicenseStore.BuildCloudStatusUri("https://example.com/", "metro-xerox");
        Assert.Equal("https://example.com/api/v1/public/license-status?slug=metro-xerox", bySlug.ToString());

        Uri loopback = ShopLicenseStore.BuildCloudStatusUri("http://localhost:8080", "shop-local");
        Assert.StartsWith("http://localhost:8080/", loopback.ToString());

        Assert.Throws<ArgumentException>(() => ShopLicenseStore.BuildCloudStatusUri("http://insecure.example.com", "shop-1"));
        Assert.Throws<ArgumentException>(() => ShopLicenseStore.BuildCloudStatusUri("file:///etc/passwd", "shop-1"));
        Assert.Throws<ArgumentException>(() => ShopLicenseStore.BuildCloudStatusUri("https://example.com", "bad/id?x=1"));
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
        {
            try { Directory.Delete(_tempDir, recursive: true); } catch { /* best-effort cleanup */ }
        }
    }
}
