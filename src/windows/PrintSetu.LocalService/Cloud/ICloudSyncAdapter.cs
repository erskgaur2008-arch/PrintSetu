namespace PrintSetu.LocalService.Cloud;

public sealed record CloudStatusResponse(
    bool Enabled,
    string Mode,
    bool IsConfigured,
    string Message);

/// <summary>
/// Optional cloud adapter boundary (Phase 16). Local printing NEVER depends on this.
/// </summary>
public interface ICloudSyncAdapter
{
    CloudStatusResponse GetStatus();
}

/// <summary>
/// Default cloud-off adapter — zero external network calls, zero shared infrastructure.
/// </summary>
public sealed class DisabledCloudSyncAdapter : ICloudSyncAdapter
{
    public CloudStatusResponse GetStatus() => new(
        Enabled: false,
        Mode: "local-only",
        IsConfigured: false,
        Message: "Optional PrintSetu cloud services are disabled. All local printing, queue, reports, and backups run independently.");
}
