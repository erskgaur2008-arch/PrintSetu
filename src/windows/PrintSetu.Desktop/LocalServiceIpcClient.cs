using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using PrintSetu.Contracts;

namespace PrintSetu.Desktop;

/// <summary>
/// Thin Named Pipe IPC client communicating with PrintSetu.LocalService.
/// Contains zero duplicated pricing, queue, or validation rules.
/// </summary>
public sealed class LocalServiceIpcClient
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _pipeName;
    private readonly TimeSpan _timeout;

    public LocalServiceIpcClient(
        string pipeName = IpcCommands.DefaultPipeName,
        TimeSpan? timeout = null)
    {
        _pipeName = pipeName;
        _timeout = timeout ?? TimeSpan.FromSeconds(5);
    }

    public Task<IpcResponse> GetHealthAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetHealth, payloadJson: null, cancellationToken);

    public Task<IpcResponse> GetDiagnosticsAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetDiagnostics, payloadJson: null, cancellationToken);

    public Task<IpcResponse> GetSettingsAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetSettings, payloadJson: null, cancellationToken);

    public Task<IpcResponse> UpdateSettingsAsync(
        UpdateLocalServiceSettingsRequest update,
        CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.UpdateSettings, JsonSerializer.Serialize(update, JsonOptions), cancellationToken);

    public Task<IpcResponse> CreatePairingCodeAsync(
        CreatePairingCodeRequest request,
        CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.CreatePairingCode, JsonSerializer.Serialize(request, JsonOptions), cancellationToken);

    public Task<IpcResponse> GetLicenseStatusAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetLicenseStatus, payloadJson: null, cancellationToken);

    public Task<IpcResponse> ActivateOfflineLicenseAsync(
        ActivateOfflineLicenseRequest request,
        CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.ActivateOfflineLicense, JsonSerializer.Serialize(request, JsonOptions), cancellationToken);

    public Task<IpcResponse> CheckCloudLicenseAsync(
        CheckCloudLicenseRequest request,
        CancellationToken cancellationToken = default) =>
        SendAsync(
            IpcCommands.CheckCloudLicense,
            JsonSerializer.Serialize(request, JsonOptions),
            cancellationToken,
            timeoutOverride: TimeSpan.FromSeconds(15));

    public Task<IpcResponse> ClearLicenseAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.ClearLicense, payloadJson: null, cancellationToken);

    public Task<IpcResponse> GetPcSyncStatusAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetPcSyncStatus, payloadJson: null, cancellationToken);

    public Task<IpcResponse> LinkPcSyncAsync(
        LinkPcSyncRequest request,
        CancellationToken cancellationToken = default) =>
        SendAsync(
            IpcCommands.LinkPcSync,
            JsonSerializer.Serialize(request, JsonOptions),
            cancellationToken,
            timeoutOverride: TimeSpan.FromSeconds(20));

    public Task<IpcResponse> SyncPcNowAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.SyncPcNow, payloadJson: null, cancellationToken, timeoutOverride: TimeSpan.FromSeconds(15));

    public Task<IpcResponse> UnlinkPcSyncAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.UnlinkPcSync, payloadJson: null, cancellationToken, timeoutOverride: TimeSpan.FromSeconds(15));

    public Task<IpcResponse> GetRemoteRelayStatusAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.GetRemoteRelayStatus, payloadJson: null, cancellationToken);

    public Task<IpcResponse> EnableRemoteRelayAsync(
        EnableRemoteRelayRequest request,
        CancellationToken cancellationToken = default) =>
        SendAsync(
            IpcCommands.EnableRemoteRelay,
            JsonSerializer.Serialize(request, JsonOptions),
            cancellationToken,
            timeoutOverride: TimeSpan.FromSeconds(25));

    public Task<IpcResponse> DisableRemoteRelayAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.DisableRemoteRelay, payloadJson: null, cancellationToken, timeoutOverride: TimeSpan.FromSeconds(10));

    public Task<IpcResponse> PollRemoteRelayNowAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.PollRemoteRelayNow, payloadJson: null, cancellationToken, timeoutOverride: TimeSpan.FromSeconds(20));

    public Task<IpcResponse> ListRemoteInboxAsync(CancellationToken cancellationToken = default) =>
        SendAsync(IpcCommands.ListRemoteInbox, payloadJson: null, cancellationToken);

    public Task<IpcResponse> GetRemoteInboxFileAsync(string id, CancellationToken cancellationToken = default) =>
        SendAsync(
            IpcCommands.GetRemoteInboxFile,
            JsonSerializer.Serialize(new RemoteInboxFileRequest(id), JsonOptions),
            cancellationToken,
            timeoutOverride: TimeSpan.FromSeconds(20));

    public Task<IpcResponse> DeleteRemoteInboxFileAsync(string id, CancellationToken cancellationToken = default) =>
        SendAsync(
            IpcCommands.DeleteRemoteInboxFile,
            JsonSerializer.Serialize(new RemoteInboxFileRequest(id), JsonOptions),
            cancellationToken);

    public static T? DeserializePayload<T>(IpcResponse response)
    {
        if (!response.Ok || string.IsNullOrWhiteSpace(response.PayloadJson))
        {
            return default;
        }

        return JsonSerializer.Deserialize<T>(response.PayloadJson, JsonOptions);
    }

    private async Task<IpcResponse> SendAsync(
        string command,
        string? payloadJson,
        CancellationToken cancellationToken,
        TimeSpan? timeoutOverride = null)
    {
        using CancellationTokenSource timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(timeoutOverride ?? _timeout);

        await using NamedPipeClientStream client =
            await LocalPipeConnector.ConnectAsync(_pipeName, timeoutCts.Token).ConfigureAwait(false);

        IpcRequest request = new(
            ProtocolVersion: IpcCommands.CurrentProtocolVersion,
            RequestId: Guid.NewGuid().ToString("N"),
            Command: command,
            PayloadJson: payloadJson);

        string requestLine = JsonSerializer.Serialize(request, JsonOptions);
        byte[] requestBytes = Encoding.UTF8.GetBytes(requestLine + "\n");
        await client.WriteAsync(requestBytes, timeoutCts.Token).ConfigureAwait(false);
        await client.FlushAsync(timeoutCts.Token).ConfigureAwait(false);

        using StreamReader reader = new(client, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
        string? responseLine = await reader.ReadLineAsync(timeoutCts.Token).ConfigureAwait(false);

        if (string.IsNullOrWhiteSpace(responseLine))
        {
            return new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: new ApiError("empty_response", "Local service closed the IPC channel without replying."));
        }

        IpcResponse? response = JsonSerializer.Deserialize<IpcResponse>(responseLine, JsonOptions);
        return response ?? new IpcResponse(
            IpcCommands.CurrentProtocolVersion,
            request.RequestId,
            Ok: false,
            Error: new ApiError("invalid_response", "Local service returned an unreadable IPC response."));
    }
}
