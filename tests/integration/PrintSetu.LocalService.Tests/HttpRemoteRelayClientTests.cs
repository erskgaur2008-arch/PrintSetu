using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.LocalService.Remote;
using Xunit;

namespace PrintSetu.LocalService.Tests;

public sealed class HttpRemoteRelayClientTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-relay-test-{Guid.NewGuid():N}");

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    [Fact]
    public async Task PollOnceAsync_WhenDisabled_SendsZeroRequestsAndReportsDisabled()
    {
        RelayConfigStore store = new(_tempDir);
        int requestCount = 0;
        using HttpClient http = new(new FakeHandler(_ =>
        {
            requestCount++;
            return new HttpResponseMessage(HttpStatusCode.OK);
        }));

        HttpRemoteRelayClient client = new(http, store);
        RemotePollResult result = await client.PollOnceAsync();

        Assert.Equal(0, requestCount);
        Assert.Equal(0, result.Fetched);
        Assert.False(client.GetStatus().Enabled);
        Assert.Equal("disabled", client.GetStatus().State);
    }

    [Fact]
    public async Task PollOnceAsync_DecryptsValidEnvelope_SanitizesName_SavesAndAcks()
    {
        var (privB64, pubB64) = RelayConfigStore.GenerateKeyPair();
        RelayConfigStore store = new(_tempDir);
        await store.SaveAsync(new RemoteRelayConfig(
            Enabled: true,
            RelayBaseUrl: "https://relay.printsetu.example",
            ShopId: "shop-win1",
            ShopToken: "PRLY_test_token_1234567890_abcdef",
            PrivateKeyPkcs8Base64: privB64,
            PublicKeySpkiBase64: pubB64,
            PollIntervalSeconds: 15));

        byte[] fileBytes = Encoding.UTF8.GetBytes("%PDF-1.4 sample content");
        string innerJson = JsonSerializer.Serialize(new
        {
            fileName = "../../evil/resume.exe",
            contentType = "application/pdf",
            fileBase64 = Convert.ToBase64String(fileBytes),
            copies = 3,
            colorMode = "color",
            duplex = "duplex",
            notes = "Urgent",
        });

        RemoteRelayEnvelope validEnv = RemoteEnvelopeCrypto.Encrypt(
            "shop-win1",
            "env-win12345",
            Convert.FromBase64String(pubB64),
            Encoding.UTF8.GetBytes(innerJson));

        RemoteRelayEnvelope tamperedEnv = validEnv with
        {
            EnvelopeId = "env-bad12345",
            CiphertextBase64 = Convert.ToBase64String(Encoding.UTF8.GetBytes("tampered")),
        };

        List<string> ackedPaths = [];
        using HttpClient http = new(new FakeHandler(req =>
        {
            string path = req.RequestUri!.AbsolutePath;
            if (req.Method == HttpMethod.Get && path == "/api/v1/shop/shop-win1/envelopes")
            {
                Assert.Equal("Bearer", req.Headers.Authorization?.Scheme);
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new
                    {
                        shopId = "shop-win1",
                        count = 2,
                        envelopes = new[] { validEnv, tamperedEnv },
                    }),
                };
            }

            if (req.Method == HttpMethod.Post && path.EndsWith("/ack", StringComparison.Ordinal))
            {
                ackedPaths.Add(path);
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { ok = true, deleted = true }),
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }));

        HttpRemoteRelayClient client = new(http, store);
        RemotePollResult result = await client.PollOnceAsync();

        Assert.Equal(2, result.Fetched);
        Assert.Equal(1, result.Accepted);
        Assert.Equal(1, result.Rejected);
        Assert.Single(ackedPaths);
        Assert.Equal("/api/v1/shop/shop-win1/envelopes/env-win12345/ack", ackedPaths[0]);

        string expectedFile = Path.Combine(store.InboxDirectory, "env-win12345_resume.bin");
        string expectedMeta = Path.Combine(store.InboxDirectory, "env-win12345.json");
        Assert.True(File.Exists(expectedFile));
        Assert.True(File.Exists(expectedMeta));
        Assert.Equal(fileBytes, await File.ReadAllBytesAsync(expectedFile));
        Assert.False(File.Exists(Path.Combine(store.InboxDirectory, "env-bad12345.json")));
        Assert.Equal("connected", client.GetStatus().State);
        Assert.True(client.GetStatus().ExternalNetworkVerified);
    }

    [Fact]
    public async Task EnableAndRegisterAsync_GeneratesKey_RegistersPublicKey_SavesConfig_AndDisablesCleanly()
    {
        RelayConfigStore store = new(_tempDir);
        string? registeredSpki = null;
        string? authHeader = null;
        int pollRequests = 0;

        using HttpClient http = new(new FakeHandler(req =>
        {
            string path = req.RequestUri!.AbsolutePath;
            if (req.Method == HttpMethod.Post && path == "/api/v1/shop/shop-oneclick/register-key")
            {
                authHeader = req.Headers.Authorization?.ToString();
                string json = req.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
                using JsonDocument doc = JsonDocument.Parse(json);
                registeredSpki = doc.RootElement.GetProperty("publicKeySpkiBase64").GetString();
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { ok = true, shopId = "shop-oneclick", publicKeySpkiBase64 = registeredSpki }),
                };
            }

            if (req.Method == HttpMethod.Get && path == "/api/v1/shop/shop-oneclick/envelopes")
            {
                pollRequests++;
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { shopId = "shop-oneclick", count = 0, envelopes = Array.Empty<object>() }),
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }));

        HttpRemoteRelayClient client = new(http, store);
        const string token = "PRLY_test_oneclick_token_1234567890abcdef";
        var (ok, snapshot, err) = await client.EnableAndRegisterAsync(new EnableRemoteRelayRequest(
            ShopId: "shop-oneclick",
            ShopToken: token,
            RelayBaseUrl: "https://relay.printsetu.example",
            PollIntervalSeconds: 10));

        Assert.True(ok);
        Assert.Null(err);
        Assert.Equal($"Bearer {token}", authHeader);
        Assert.False(string.IsNullOrWhiteSpace(registeredSpki));
        Assert.True(snapshot.Enabled);
        Assert.Equal("connected", snapshot.State);
        Assert.Equal(registeredSpki, snapshot.PublicKeySpkiBase64);
        Assert.Equal("https://erskgaur2008-arch.github.io/PrintSetu/?relay=shop-oneclick", snapshot.CustomerQrUrl);
        Assert.Equal(1, pollRequests);

        // Re-enabling for the same shop reuses the existing ECDH keypair.
        var (ok2, snapshot2, _) = await client.EnableAndRegisterAsync(new EnableRemoteRelayRequest(
            ShopId: "shop-oneclick",
            ShopToken: token,
            RelayBaseUrl: "https://relay.printsetu.example",
            PollIntervalSeconds: 20));
        Assert.True(ok2);
        Assert.Equal(registeredSpki, snapshot2.PublicKeySpkiBase64);
        Assert.Equal(20, snapshot2.PollIntervalSeconds);

        // Disable clears enabled flag & stored token.
        RemoteRelayStatusSnapshot disabled = await client.DisableAsync();
        Assert.False(disabled.Enabled);
        Assert.Equal("disabled", disabled.State);
        Assert.Null(store.Current.ShopToken);
    }

    [Fact]
    public async Task EnableAndRegisterAsync_WhenRelayRejectsToken_ReturnsErrorAndLeavesDisabled()
    {
        RelayConfigStore store = new(_tempDir);
        using HttpClient http = new(new FakeHandler(_ => new HttpResponseMessage(HttpStatusCode.Unauthorized)
        {
            Content = JsonContent.Create(new { error = "Unauthorized shop relay token." }),
        }));

        HttpRemoteRelayClient client = new(http, store);
        var (ok, snapshot, err) = await client.EnableAndRegisterAsync(new EnableRemoteRelayRequest(
            ShopId: "shop-bad",
            ShopToken: "PRLY_wrong_token_1234567890_abcdef",
            RelayBaseUrl: "https://relay.printsetu.example"));

        Assert.False(ok);
        Assert.NotNull(err);
        Assert.Equal("Unauthorized shop relay token.", err!.Message);
        Assert.False(snapshot.Enabled);
        Assert.False(store.Current.Enabled);
    }

    private sealed class FakeHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(responder(request));
    }
}
