using System.Text.Json;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.LocalService.Cloud;
using PrintSetu.LocalService.Remote;
using PrintSetu.LocalService.Security;

namespace PrintSetu.LocalService;

/// <summary>
/// Dispatches validated Named Pipe IPC requests to local service operations.
/// </summary>
public sealed partial class IpcCommandDispatcher
{
    public const int MaxMessageBytes = 64 * 1024; // 64 KiB cap for IPC control messages

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly LocalServiceState _state;
    private readonly ServiceDiagnosticsProvider _diagnostics;
    private readonly PairingAndTokenService _pairing;
    private readonly ShopLicenseStore _licenseStore;
    private readonly CloudLicenseStatusClient _cloudLicenseClient;
    private readonly ILogger<IpcCommandDispatcher> _logger;
    private readonly PcSyncStore? _pcSyncStore;
    private readonly CloudDashboardSyncClient? _pcSyncClient;
    private readonly HttpRemoteRelayClient? _remoteRelayClient;
    private readonly RemoteInboxStore? _remoteInbox;

    public IpcCommandDispatcher(
        LocalServiceState state,
        ServiceDiagnosticsProvider diagnostics,
        PairingAndTokenService pairing,
        ShopLicenseStore licenseStore,
        CloudLicenseStatusClient cloudLicenseClient,
        ILogger<IpcCommandDispatcher> logger,
        PcSyncStore? pcSyncStore = null,
        CloudDashboardSyncClient? pcSyncClient = null,
        IRemoteRelayClient? remoteRelayClient = null,
        RemoteInboxStore? remoteInbox = null)
    {
        _state = state;
        _diagnostics = diagnostics;
        _pairing = pairing;
        _licenseStore = licenseStore;
        _cloudLicenseClient = cloudLicenseClient;
        _logger = logger;
        _pcSyncStore = pcSyncStore;
        _pcSyncClient = pcSyncClient;
        _remoteRelayClient = remoteRelayClient as HttpRemoteRelayClient;
        _remoteInbox = remoteInbox;
    }

    public async Task<IpcResponse> HandleRawLineAsync(string rawLine, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(rawLine))
        {
            return ErrorResponse(string.Empty, "empty_request", "IPC request line cannot be empty.");
        }

        if (System.Text.Encoding.UTF8.GetByteCount(rawLine) > MaxMessageBytes)
        {
            return ErrorResponse(string.Empty, "payload_too_large", $"IPC message exceeds {MaxMessageBytes} bytes.");
        }

        IpcRequest? request;
        try
        {
            request = JsonSerializer.Deserialize<IpcRequest>(rawLine, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(string.Empty, "invalid_json", "IPC request could not be parsed as valid JSON.");
        }

        if (request is null || string.IsNullOrWhiteSpace(request.Command))
        {
            return ErrorResponse(request?.RequestId ?? string.Empty, "invalid_request", "IPC command is required.");
        }

        if (request.ProtocolVersion != IpcCommands.CurrentProtocolVersion)
        {
            return ErrorResponse(
                request.RequestId,
                "unsupported_protocol_version",
                $"Unsupported IPC protocol version '{request.ProtocolVersion}'. Expected '{IpcCommands.CurrentProtocolVersion}'.");
        }

        try
        {
            return request.Command switch
            {
                IpcCommands.Ping => OkResponse(request.RequestId, new { status = "pong", utcNow = DateTimeOffset.UtcNow }),
                IpcCommands.GetHealth => OkResponse(
                    request.RequestId,
                    _diagnostics.BuildHealth(_state.CurrentSettings, _state.DatabaseStatus, _state.VaultStatus)),
                IpcCommands.GetSettings => OkResponse(request.RequestId, _state.CurrentSettings),
                IpcCommands.GetDiagnostics => OkResponse(
                    request.RequestId,
                    _diagnostics.BuildDiagnostics(_state.CurrentSettings, _state.DataDirectory, _state.StartupWarnings)),
                IpcCommands.UpdateSettings => await HandleUpdateSettingsAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.CreatePairingCode => HandleCreatePairingCode(request),
                IpcCommands.GetLicenseStatus => OkResponse(request.RequestId, _licenseStore.GetSnapshot()),
                IpcCommands.ActivateOfflineLicense => await HandleActivateOfflineLicenseAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.CheckCloudLicense => await HandleCheckCloudLicenseAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.ClearLicense => OkResponse(
                    request.RequestId,
                    await _licenseStore.ClearAsync(cancellationToken).ConfigureAwait(false)),
                IpcCommands.GetPcSyncStatus => _pcSyncStore is not null
                    ? OkResponse(request.RequestId, _pcSyncStore.GetStatusSnapshot())
                    : ErrorResponse(request.RequestId, "sync_unavailable", "PC sync store is not configured."),
                IpcCommands.LinkPcSync => await HandleLinkPcSyncAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.SyncPcNow => await HandleSyncPcNowAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.UnlinkPcSync => _pcSyncClient is not null
                    ? OkResponse(request.RequestId, await _pcSyncClient.UnlinkAsync(cancellationToken).ConfigureAwait(false))
                    : ErrorResponse(request.RequestId, "sync_unavailable", "PC sync client is not configured."),
                IpcCommands.GetRemoteRelayStatus => _remoteRelayClient is not null
                    ? OkResponse(request.RequestId, _remoteRelayClient.GetDetailedStatus())
                    : ErrorResponse(request.RequestId, "relay_unavailable", "Remote relay client is not configured."),
                IpcCommands.EnableRemoteRelay => await HandleEnableRemoteRelayAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.DisableRemoteRelay => _remoteRelayClient is not null
                    ? OkResponse(request.RequestId, await _remoteRelayClient.DisableAsync(cancellationToken).ConfigureAwait(false))
                    : ErrorResponse(request.RequestId, "relay_unavailable", "Remote relay client is not configured."),
                IpcCommands.PollRemoteRelayNow => await HandlePollRemoteRelayNowAsync(request, cancellationToken)
                    .ConfigureAwait(false),
                IpcCommands.ListRemoteInbox => _remoteInbox is not null
                    ? OkResponse(request.RequestId, _remoteInbox.List())
                    : ErrorResponse(request.RequestId, "inbox_unavailable", "Received files are not configured."),
                IpcCommands.GetRemoteInboxFile => HandleRemoteInboxFile(request, delete: false),
                IpcCommands.DeleteRemoteInboxFile => HandleRemoteInboxFile(request, delete: true),
                _ => ErrorResponse(request.RequestId, "unknown_command", $"Unknown IPC command '{request.Command}'."),
            };
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogCommandError(_logger, ex, request.Command);
            return ErrorResponse(request.RequestId, "internal_error", "An internal service error occurred.");
        }
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Unhandled error executing IPC command {Command}")]
    private static partial void LogCommandError(ILogger logger, Exception ex, string command);

    private IpcResponse HandleCreatePairingCode(IpcRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "Pairing code request payload is required.");
        }

        CreatePairingCodeRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<CreatePairingCodeRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Pairing code payload is invalid JSON.");
        }

        if (req is null)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Pairing code payload cannot be null.");
        }

        try
        {
            PairingCodeResponse created = _pairing.CreatePairingCode(req);
            return OkResponse(request.RequestId, created);
        }
        catch (ArgumentException ex)
        {
            return ErrorResponse(request.RequestId, "invalid_request", ex.Message);
        }
    }

    private async Task<IpcResponse> HandleUpdateSettingsAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "Settings update payload is required.");
        }

        UpdateLocalServiceSettingsRequest? update;
        try
        {
            update = JsonSerializer.Deserialize<UpdateLocalServiceSettingsRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Settings update payload is invalid JSON.");
        }

        if (update is null)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Settings update payload cannot be null.");
        }

        (bool ok, LocalServiceSettings? saved, ApiError? error) =
            await _state.UpdateSettingsAsync(update, cancellationToken).ConfigureAwait(false);

        return ok && saved is not null
            ? OkResponse(request.RequestId, saved)
            : new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: error ?? new ApiError("invalid_settings", "Settings update failed."));
    }

    private async Task<IpcResponse> HandleActivateOfflineLicenseAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "Offline activation payload is required.");
        }

        ActivateOfflineLicenseRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<ActivateOfflineLicenseRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Offline activation payload is invalid JSON.");
        }

        if (req is null)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Offline activation payload cannot be null.");
        }

        (bool ok, ShopActivationSnapshot snapshot, ApiError? error) =
            await _licenseStore.ActivateOfflineAsync(req, cancellationToken: cancellationToken).ConfigureAwait(false);

        return ok
            ? OkResponse(request.RequestId, snapshot)
            : new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: error ?? new ApiError("invalid_license", "Offline license activation failed."));
    }

    private async Task<IpcResponse> HandleCheckCloudLicenseAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "Cloud check payload is required.");
        }

        CheckCloudLicenseRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<CheckCloudLicenseRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Cloud check payload is invalid JSON.");
        }

        if (req is null || string.IsNullOrWhiteSpace(req.ShopIdOrSlug))
        {
            return ErrorResponse(request.RequestId, "invalid_request", "Shop ID or slug is required.");
        }

        (bool ok, CloudLicenseStatusPayload? payload, ApiError? error) =
            await _cloudLicenseClient.FetchStatusAsync(req.CloudBaseUrl, req.ShopIdOrSlug, cancellationToken)
                .ConfigureAwait(false);

        if (!ok || payload is null)
        {
            return new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: error ?? new ApiError("cloud_error", "Failed to verify shop status from cloud."));
        }

        string baseUrl = ShopLicenseStore.ValidateAndNormalizeCloudBaseUrl(req.CloudBaseUrl);
        ShopActivationSnapshot saved = await _licenseStore
            .ApplyCloudStatusAsync(baseUrl, payload, cancellationToken: cancellationToken)
            .ConfigureAwait(false);
        return OkResponse(request.RequestId, saved);
    }

    private async Task<IpcResponse> HandleLinkPcSyncAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (_pcSyncClient is null)
        {
            return ErrorResponse(request.RequestId, "sync_unavailable", "PC sync client is not configured.");
        }

        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "PC sync link payload is required.");
        }

        LinkPcSyncRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<LinkPcSyncRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "PC sync link payload is invalid JSON.");
        }

        if (req is null)
        {
            return ErrorResponse(request.RequestId, "invalid_request", "Shop Login ID and password are required.");
        }

        var (ok, snapshot, error) = await _pcSyncClient.LinkAsync(req, cancellationToken).ConfigureAwait(false);
        return ok
            ? OkResponse(request.RequestId, snapshot)
            : new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: error ?? new ApiError("link_failed", "Could not link PC software."));
    }

    private async Task<IpcResponse> HandleSyncPcNowAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (_pcSyncClient is null || _pcSyncStore is null)
        {
            return ErrorResponse(request.RequestId, "sync_unavailable", "PC sync client is not configured.");
        }

        if (_pcSyncStore.GetActiveLink() is null)
        {
            return ErrorResponse(request.RequestId, "not_linked", "PC software is not linked to a Shop Dashboard yet.");
        }

        _ = await _pcSyncClient.PushSnapshotAsync(cancellationToken).ConfigureAwait(false);
        return OkResponse(request.RequestId, _pcSyncStore.GetStatusSnapshot());
    }

    private async Task<IpcResponse> HandleEnableRemoteRelayAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (_remoteRelayClient is null)
        {
            return ErrorResponse(request.RequestId, "relay_unavailable", "Remote relay client is not configured.");
        }

        if (string.IsNullOrWhiteSpace(request.PayloadJson))
        {
            return ErrorResponse(request.RequestId, "missing_payload", "Remote relay enable payload is required.");
        }

        EnableRemoteRelayRequest? req;
        try
        {
            req = JsonSerializer.Deserialize<EnableRemoteRelayRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "Remote relay enable payload is invalid JSON.");
        }

        if (req is null)
        {
            return ErrorResponse(request.RequestId, "invalid_request", "Shop ID and Relay Token are required.");
        }

        var (ok, snapshot, error) = await _remoteRelayClient.EnableAndRegisterAsync(req, cancellationToken)
            .ConfigureAwait(false);
        return ok
            ? OkResponse(request.RequestId, snapshot)
            : new IpcResponse(
                IpcCommands.CurrentProtocolVersion,
                request.RequestId,
                Ok: false,
                Error: error ?? new ApiError("relay_enable_failed", "Could not enable 4G/5G remote relay."));
    }

    private async Task<IpcResponse> HandlePollRemoteRelayNowAsync(IpcRequest request, CancellationToken cancellationToken)
    {
        if (_remoteRelayClient is null)
        {
            return ErrorResponse(request.RequestId, "relay_unavailable", "Remote relay client is not configured.");
        }

        RemoteRelayStatusSnapshot before = _remoteRelayClient.GetDetailedStatus();
        if (!before.Enabled)
        {
            return ErrorResponse(request.RequestId, "relay_disabled", "4G/5G remote relay is not enabled yet.");
        }

        _ = await _remoteRelayClient.PollOnceAsync(cancellationToken).ConfigureAwait(false);
        return OkResponse(request.RequestId, _remoteRelayClient.GetDetailedStatus());
    }

    public static string SerializeResponse(IpcResponse response) =>
        JsonSerializer.Serialize(response, JsonOptions);

    private IpcResponse HandleRemoteInboxFile(IpcRequest request, bool delete)
    {
        if (_remoteInbox is null)
        {
            return ErrorResponse(request.RequestId, "inbox_unavailable", "Received files are not configured.");
        }

        RemoteInboxFileRequest? req = null;
        try
        {
            req = string.IsNullOrWhiteSpace(request.PayloadJson)
                ? null
                : JsonSerializer.Deserialize<RemoteInboxFileRequest>(request.PayloadJson, JsonOptions);
        }
        catch (JsonException)
        {
            // Reported as invalid_payload below.
        }

        if (req is null || string.IsNullOrWhiteSpace(req.Id))
        {
            return ErrorResponse(request.RequestId, "invalid_payload", "A received file id is required.");
        }

        if (delete)
        {
            return _remoteInbox.Delete(req.Id)
                ? OkResponse(request.RequestId, _remoteInbox.List())
                : ErrorResponse(request.RequestId, "not_found", "That received file no longer exists.");
        }

        RemoteInboxFileContent? content = _remoteInbox.Read(req.Id);
        return content is not null
            ? OkResponse(request.RequestId, content)
            : ErrorResponse(request.RequestId, "not_found", "The file is missing or is not a valid PDF or image.");
    }

    private static IpcResponse OkResponse<T>(string requestId, T payload) =>
        new(
            IpcCommands.CurrentProtocolVersion,
            requestId,
            Ok: true,
            PayloadJson: JsonSerializer.Serialize(payload, JsonOptions));

    private static IpcResponse ErrorResponse(string requestId, string code, string message) =>
        new(
            IpcCommands.CurrentProtocolVersion,
            requestId,
            Ok: false,
            Error: new ApiError(code, message));
}
