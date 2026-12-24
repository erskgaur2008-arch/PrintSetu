namespace PrintSetu.Contracts;

/// <summary>
/// Persisted configuration for PrintSetu.LocalService.
/// </summary>
public sealed record LocalServiceSettings
{
    public const int CurrentSchemaVersion = 1;

    public int SchemaVersion { get; init; } = CurrentSchemaVersion;

    public string ShopName { get; init; } = "PrintSetu Shop";

    /// <summary>
    /// Loopback-only by default in Phase 2. Non-loopback LAN binding requires Phase 6 TLS/pairing opt-in.
    /// </summary>
    public string BindHost { get; init; } = "127.0.0.1";

    public int BindPort { get; init; } = 5140;

    public string PipeName { get; init; } = IpcCommands.DefaultPipeName;

    public string? DataDirectory { get; init; }

    /// <summary>
    /// Hours to retain completed/cancelled customer documents (ADR 0008: default 24h, range 1–720h).
    /// </summary>
    public int DocumentRetentionHours { get; init; } = 24;

    /// <summary>
    /// Maximum upload size per file in bytes (default 25 MiB, range 1 MiB–250 MiB).
    /// </summary>
    public long MaxUploadBytes { get; init; } = 25L * 1024 * 1024;

    /// <summary>
    /// Cloud features are optional and disabled by default.
    /// </summary>
    public bool CloudEnabled { get; init; }
}

/// <summary>
/// Restricted subset of settings editable by the operator shell in Phase 2.
/// </summary>
public sealed record UpdateLocalServiceSettingsRequest(
    string ShopName,
    int BindPort,
    int DocumentRetentionHours,
    long MaxUploadBytes);

/// <summary>
/// Publicly safe service identity payload for GET /api/v1/system/info.
/// Contains no secrets, filesystem paths, or internal network topology.
/// </summary>
public sealed record SystemInfoResponse(
    string Product,
    string ServiceName,
    string Version,
    string Mode,
    bool CloudEnabled);

/// <summary>
/// Health snapshot returned by GET /health and IPC get_health.
/// </summary>
public sealed record ServiceHealthSnapshot(
    string Status,
    string Version,
    DateTimeOffset StartedAtUtc,
    long UptimeSeconds,
    string DatabaseStatus,
    string VaultStatus,
    bool CloudEnabled,
    string Mode,
    string BindEndpoint);

/// <summary>
/// Detailed local diagnostics exposed strictly over the authenticated/ACL-protected IPC channel.
/// </summary>
public sealed record DiagnosticsReport(
    string ServiceVersion,
    string OsDescription,
    string FrameworkDescription,
    int ProcessId,
    string BindEndpoint,
    string PipeName,
    string DataDirectory,
    long FreeDiskBytes,
    long TotalDiskBytes,
    DateTimeOffset StartedAtUtc,
    long UptimeSeconds,
    IReadOnlyList<string> Warnings);
