using PrintSetu.Core;

namespace PrintSetu.LocalService.Cloud;

/// <summary>
/// Background heartbeat that pushes anonymized dashboard snapshots every 30 seconds
/// whenever the shop PC is linked to its Cloud Dashboard. Completely non-blocking
/// when unlinked or offline.
/// </summary>
public sealed partial class CloudDashboardSyncHostedService : BackgroundService
{
    private static readonly TimeSpan SyncInterval = TimeSpan.FromSeconds(30);

    private readonly PcSyncStore _syncStore;
    private readonly CloudDashboardSyncClient _syncClient;
    private readonly ILogger<CloudDashboardSyncHostedService> _logger;

    public CloudDashboardSyncHostedService(
        PcSyncStore syncStore,
        CloudDashboardSyncClient syncClient,
        ILogger<CloudDashboardSyncHostedService> logger)
    {
        _syncStore = syncStore;
        _syncClient = syncClient;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using PeriodicTimer timer = new(SyncInterval);
        try
        {
            // Initial push shortly after startup if already linked.
            if (_syncStore.GetActiveLink() is not null)
            {
                _ = await _syncClient.PushSnapshotAsync(stoppingToken).ConfigureAwait(false);
            }

            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
            {
                if (_syncStore.GetActiveLink() is null)
                {
                    continue;
                }

                try
                {
                    _ = await _syncClient.PushSnapshotAsync(stoppingToken).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    LogSyncLoopError(_logger, ex);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Graceful shutdown.
        }
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Periodic cloud dashboard sync push skipped after transient error.")]
    private static partial void LogSyncLoopError(ILogger logger, Exception ex);
}
