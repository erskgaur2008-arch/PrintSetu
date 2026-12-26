using System.IO.Pipes;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.LocalService.Cloud;
using PrintSetu.LocalService.Security;

namespace PrintSetu.LocalService.Tests;

public sealed class LocalServiceIntegrationTests : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _tempDir;

    public LocalServiceIntegrationTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-svc-tests-{Guid.NewGuid():N}");
    }

    [Fact]
    public async Task HttpEndpoints_ReturnExpectedHealthAndPublicSystemInfo()
    {
        using var factory = CreateFactory(disablePipe: true, pipeName: $"ps-test-{Guid.NewGuid():N}");
        using HttpClient client = factory.CreateClient();

        HttpResponseMessage healthRes = await client.GetAsync("/health");
        Assert.Equal(HttpStatusCode.OK, healthRes.StatusCode);

        ServiceHealthSnapshot? health = await healthRes.Content.ReadFromJsonAsync<ServiceHealthSnapshot>(JsonOptions);
        Assert.NotNull(health);
        Assert.Equal("ok", health.Status);
        Assert.Equal("ok", health.DatabaseStatus);
        Assert.Equal("ok", health.VaultStatus);
        Assert.Equal("local-only", health.Mode);
        Assert.False(health.CloudEnabled);

        HttpResponseMessage infoRes = await client.GetAsync("/api/v1/system/info");
        Assert.Equal(HttpStatusCode.OK, infoRes.StatusCode);

        string rawInfo = await infoRes.Content.ReadAsStringAsync();
        Assert.DoesNotContain(_tempDir, rawInfo, StringComparison.OrdinalIgnoreCase);

        SystemInfoResponse? info = JsonSerializer.Deserialize<SystemInfoResponse>(rawInfo, JsonOptions);
        Assert.NotNull(info);
        Assert.Equal("PrintSetu", info.Product);
        Assert.Equal("PrintSetu.LocalService", info.ServiceName);

        HttpResponseMessage missingRes = await client.GetAsync("/api/v1/admin/settings");
        Assert.Equal(HttpStatusCode.NotFound, missingRes.StatusCode);
    }

    [Fact]
    public async Task NamedPipeIpc_EndToEndCommandsAndValidationWork()
    {
        string pipeName = $"ps-ipc-{Guid.NewGuid():N}";
        using JsonSettingsStore store = new(_tempDir);
        var (settings, warnings) = await store.LoadOrCreateAsync();
        settings = settings with { PipeName = pipeName };

        LocalServiceState state = new(store, settings, warnings);
        state.SetStorageHealth("ok", "ok");
        ServiceDiagnosticsProvider diagnostics = new("0.1.0-ipc");
        using ShopLicenseStore licenseStore = new(_tempDir);
        using HttpClient httpClient = new();
        IpcCommandDispatcher dispatcher = new(
            state,
            diagnostics,
            new PairingAndTokenService(),
            licenseStore,
            new CloudLicenseStatusClient(httpClient),
            NullLogger<IpcCommandDispatcher>.Instance);
        using IpcNamedPipeHostedService pipeServer = new(state, dispatcher, NullLogger<IpcNamedPipeHostedService>.Instance);

        using CancellationTokenSource cts = new(TimeSpan.FromSeconds(15));
        await pipeServer.StartAsync(cts.Token);

        try
        {
            // 1. Ping
            IpcResponse ping = await SendIpcAsync(pipeName, IpcCommands.Ping, null, cts.Token);
            Assert.True(ping.Ok);
            Assert.Contains("pong", ping.PayloadJson, StringComparison.OrdinalIgnoreCase);

            // 2. GetHealth
            IpcResponse healthResp = await SendIpcAsync(pipeName, IpcCommands.GetHealth, null, cts.Token);
            Assert.True(healthResp.Ok);
            ServiceHealthSnapshot? health = JsonSerializer.Deserialize<ServiceHealthSnapshot>(healthResp.PayloadJson!, JsonOptions);
            Assert.NotNull(health);
            Assert.Equal("ok", health.Status);

            // 3. Invalid update rejected server-side
            UpdateLocalServiceSettingsRequest invalidUpdate = new(
                ShopName: "",
                BindPort: 80,
                DocumentRetentionHours: 0,
                MaxUploadBytes: 100);
            IpcResponse badResp = await SendIpcAsync(
                pipeName,
                IpcCommands.UpdateSettings,
                JsonSerializer.Serialize(invalidUpdate, JsonOptions),
                cts.Token);
            Assert.False(badResp.Ok);
            Assert.Equal("invalid_settings", badResp.Error?.Code);
            Assert.NotNull(badResp.Error?.Details);
            Assert.Equal(4, badResp.Error.Details.Count);

            // 4. Valid update persisted to disk
            UpdateLocalServiceSettingsRequest validUpdate = new(
                ShopName: "Bharat Print Hub",
                BindPort: 5199,
                DocumentRetentionHours: 72,
                MaxUploadBytes: 32L * 1024 * 1024);
            IpcResponse goodResp = await SendIpcAsync(
                pipeName,
                IpcCommands.UpdateSettings,
                JsonSerializer.Serialize(validUpdate, JsonOptions),
                cts.Token);
            Assert.True(goodResp.Ok);

            using JsonSettingsStore verifyStore = new(_tempDir);
            var (persisted, _) = await verifyStore.LoadOrCreateAsync(cts.Token);
            Assert.Equal("Bharat Print Hub", persisted.ShopName);
            Assert.Equal(5199, persisted.BindPort);
            Assert.Equal(72, persisted.DocumentRetentionHours);

            // 5. GetDiagnostics
            IpcResponse diagResp = await SendIpcAsync(pipeName, IpcCommands.GetDiagnostics, null, cts.Token);
            Assert.True(diagResp.Ok);
            DiagnosticsReport? diag = JsonSerializer.Deserialize<DiagnosticsReport>(diagResp.PayloadJson!, JsonOptions);
            Assert.NotNull(diag);
            Assert.Equal(pipeName, diag.PipeName);
            Assert.Equal(Environment.ProcessId, diag.ProcessId);

            // 6. GetLicenseStatus returns unlicensed by default (local-first allowed)
            IpcResponse licenseResp = await SendIpcAsync(pipeName, IpcCommands.GetLicenseStatus, null, cts.Token);
            Assert.True(licenseResp.Ok);
            ShopActivationSnapshot? license = JsonSerializer.Deserialize<ShopActivationSnapshot>(licenseResp.PayloadJson!, JsonOptions);
            Assert.NotNull(license);
            Assert.Equal("unlicensed", license.Status);
            Assert.True(license.AllowsOperation);

            // 7. Unknown command handled safely
            IpcResponse unknownResp = await SendIpcAsync(pipeName, "delete_everything", null, cts.Token);
            Assert.False(unknownResp.Ok);
            Assert.Equal("unknown_command", unknownResp.Error?.Code);
        }
        finally
        {
            await cts.CancelAsync();
            await pipeServer.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task IpcDispatcher_RejectsMalformedOversizedAndWrongVersionMessages()
    {
        using JsonSettingsStore store = new(_tempDir);
        var (settings, warnings) = await store.LoadOrCreateAsync();
        LocalServiceState state = new(store, settings, warnings);
        using ShopLicenseStore licenseStore = new(_tempDir);
        using HttpClient httpClient = new();
        IpcCommandDispatcher dispatcher = new(
            state,
            new ServiceDiagnosticsProvider("0.1.0-test"),
            new PairingAndTokenService(),
            licenseStore,
            new CloudLicenseStatusClient(httpClient),
            NullLogger<IpcCommandDispatcher>.Instance);

        IpcResponse badJson = await dispatcher.HandleRawLineAsync("{broken", CancellationToken.None);
        Assert.False(badJson.Ok);
        Assert.Equal("invalid_json", badJson.Error?.Code);

        IpcResponse wrongVersion = await dispatcher.HandleRawLineAsync(
            JsonSerializer.Serialize(new IpcRequest(999, "r1", IpcCommands.Ping), JsonOptions),
            CancellationToken.None);
        Assert.False(wrongVersion.Ok);
        Assert.Equal("unsupported_protocol_version", wrongVersion.Error?.Code);

        string oversized = new('a', IpcCommandDispatcher.MaxMessageBytes + 10);
        IpcResponse tooLarge = await dispatcher.HandleRawLineAsync(oversized, CancellationToken.None);
        Assert.False(tooLarge.Ok);
        Assert.Equal("payload_too_large", tooLarge.Error?.Code);
    }

    private WebApplicationFactory<Program> CreateFactory(bool disablePipe, string pipeName) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Testing");
            builder.UseSetting("PrintSetu:DataDirectory", _tempDir);
            builder.UseSetting("PrintSetu:PipeName", pipeName);
            builder.UseSetting("PrintSetu:DisablePipeListener", disablePipe ? "true" : "false");
            builder.UseSetting("PrintSetu:UseConfiguredUrls", "false");
        });

    private static async Task<IpcResponse> SendIpcAsync(
        string pipeName,
        string command,
        string? payloadJson,
        CancellationToken cancellationToken)
    {
        PipeOptions options = OperatingSystem.IsWindows()
            ? PipeOptions.Asynchronous
            : PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly;

        await using NamedPipeClientStream client = new(
            ".",
            pipeName,
            PipeDirection.InOut,
            options);
        await client.ConnectAsync(cancellationToken);

        IpcRequest req = new(IpcCommands.CurrentProtocolVersion, Guid.NewGuid().ToString("N"), command, payloadJson);
        byte[] requestBytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(req, JsonOptions) + "\n");
        await client.WriteAsync(requestBytes, cancellationToken);
        await client.FlushAsync(cancellationToken);

        using StreamReader reader = new(client, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
        string? responseLine = await reader.ReadLineAsync(cancellationToken);
        Assert.NotNull(responseLine);

        IpcResponse? response = JsonSerializer.Deserialize<IpcResponse>(responseLine, JsonOptions);
        Assert.NotNull(response);
        Assert.Equal(req.RequestId, response.RequestId);
        return response;
    }

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }
}
