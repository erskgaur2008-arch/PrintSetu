using System.Runtime.InteropServices;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Produces real local runtime health and diagnostic snapshots without exposing secrets.
/// </summary>
public sealed class ServiceDiagnosticsProvider
{
    public const long LowDiskWarningThresholdBytes = 1024L * 1024 * 1024; // 1 GiB

    private readonly DateTimeOffset _startedAtUtc;
    private readonly string _version;
    private readonly TimeProvider _timeProvider;

    public ServiceDiagnosticsProvider(string version, TimeProvider? timeProvider = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(version);
        _version = version;
        _timeProvider = timeProvider ?? TimeProvider.System;
        _startedAtUtc = _timeProvider.GetUtcNow();
    }

    public DateTimeOffset StartedAtUtc => _startedAtUtc;

    public long GetUptimeSeconds()
    {
        TimeSpan elapsed = _timeProvider.GetUtcNow() - _startedAtUtc;
        return Math.Max(0, (long)elapsed.TotalSeconds);
    }

    public ServiceHealthSnapshot BuildHealth(
        LocalServiceSettings settings,
        string databaseStatus = "not_initialized",
        string vaultStatus = "not_initialized")
    {
        ArgumentNullException.ThrowIfNull(settings);

        return new ServiceHealthSnapshot(
            Status: string.Equals(databaseStatus, "ok", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(vaultStatus, "ok", StringComparison.OrdinalIgnoreCase)
                ? "ok"
                : "degraded",
            Version: _version,
            StartedAtUtc: _startedAtUtc,
            UptimeSeconds: GetUptimeSeconds(),
            DatabaseStatus: databaseStatus,
            VaultStatus: vaultStatus,
            CloudEnabled: settings.CloudEnabled,
            Mode: "local-only",
            BindEndpoint: $"http://{settings.BindHost}:{settings.BindPort}");
    }

    public DiagnosticsReport BuildDiagnostics(
        LocalServiceSettings settings,
        string dataDirectory,
        IReadOnlyList<string> startupWarnings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        ArgumentNullException.ThrowIfNull(startupWarnings);

        List<string> warnings = [.. startupWarnings];
        long freeBytes = -1;
        long totalBytes = -1;

        try
        {
            string fullPath = Path.GetFullPath(dataDirectory);
            string? root = Path.GetPathRoot(fullPath);
            if (!string.IsNullOrWhiteSpace(root))
            {
                DriveInfo drive = new(root);
                if (drive.IsReady)
                {
                    freeBytes = drive.AvailableFreeSpace;
                    totalBytes = drive.TotalSize;
                    if (freeBytes < LowDiskWarningThresholdBytes)
                    {
                        warnings.Add($"Low disk space on '{root}': {freeBytes / (1024 * 1024)} MiB available.");
                    }
                }
            }
        }
        catch (IOException ex)
        {
            warnings.Add($"Could not inspect disk space: {ex.Message}");
        }
        catch (UnauthorizedAccessException ex)
        {
            warnings.Add($"Insufficient permissions to inspect disk space: {ex.Message}");
        }

        return new DiagnosticsReport(
            ServiceVersion: _version,
            OsDescription: RuntimeInformation.OSDescription,
            FrameworkDescription: RuntimeInformation.FrameworkDescription,
            ProcessId: Environment.ProcessId,
            BindEndpoint: $"http://{settings.BindHost}:{settings.BindPort}",
            PipeName: settings.PipeName,
            DataDirectory: Path.GetFullPath(dataDirectory),
            FreeDiskBytes: freeBytes,
            TotalDiskBytes: totalBytes,
            StartedAtUtc: _startedAtUtc,
            UptimeSeconds: GetUptimeSeconds(),
            Warnings: warnings);
    }
}
