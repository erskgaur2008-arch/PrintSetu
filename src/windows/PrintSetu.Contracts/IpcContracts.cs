namespace PrintSetu.Contracts;

/// <summary>
/// Stable IPC and API error payload.
/// </summary>
public sealed record ApiError(string Code, string Message, IReadOnlyDictionary<string, string>? Details = null);

/// <summary>
/// Versioned JSON-line request envelope sent over the local Named Pipe IPC channel.
/// </summary>
public sealed record IpcRequest(
    int ProtocolVersion,
    string RequestId,
    string Command,
    string? PayloadJson = null);

/// <summary>
/// Versioned JSON-line response envelope returned by PrintSetu.LocalService.
/// </summary>
public sealed record IpcResponse(
    int ProtocolVersion,
    string RequestId,
    bool Ok,
    string? PayloadJson = null,
    ApiError? Error = null);

/// <summary>
/// Canonical IPC command names shared by PrintSetu.LocalService and PrintSetu.Desktop.
/// </summary>
public static class IpcCommands
{
    public const int CurrentProtocolVersion = 1;
    public const string DefaultPipeName = "PrintSetu.LocalService.Ipc";

    public const string Ping = "ping";
    public const string GetHealth = "get_health";
    public const string GetSettings = "get_settings";
    public const string UpdateSettings = "update_settings";
    public const string GetDiagnostics = "get_diagnostics";
    public const string CreatePairingCode = "create_pairing_code";
    public const string GetLicenseStatus = "get_license_status";
    public const string ActivateOfflineLicense = "activate_offline_license";
    public const string CheckCloudLicense = "check_cloud_license";
    public const string ClearLicense = "clear_license";
    public const string GetPcSyncStatus = "get_pc_sync_status";
    public const string LinkPcSync = "link_pc_sync";
    public const string SyncPcNow = "sync_pc_now";
    public const string UnlinkPcSync = "unlink_pc_sync";
    public const string GetRemoteRelayStatus = "get_remote_relay_status";
    public const string EnableRemoteRelay = "enable_remote_relay";
    public const string DisableRemoteRelay = "disable_remote_relay";
    public const string PollRemoteRelayNow = "poll_remote_relay_now";
    public const string ListRemoteInbox = "list_remote_inbox";
    public const string GetRemoteInboxFile = "get_remote_inbox_file";
    public const string DeleteRemoteInboxFile = "delete_remote_inbox_file";
}
