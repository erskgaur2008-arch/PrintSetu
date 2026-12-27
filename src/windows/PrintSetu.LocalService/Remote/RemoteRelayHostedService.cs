namespace PrintSetu.LocalService.Remote;

/// <summary>
/// Periodically polls the optional 4G/5G E2EE relay when enabled in remote-relay.json.
/// Sleeps idle with zero outbound network traffic whenever disabled.
/// </summary>
public sealed class RemoteRelayHostedService : BackgroundService
{
    private readonly RelayConfigStore _configStore;
    private readonly HttpRemoteRelayClient _relayClient;

    public RemoteRelayHostedService(RelayConfigStore configStore, HttpRemoteRelayClient relayClient)
    {
        _configStore = configStore;
        _relayClient = relayClient;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            RemoteRelayConfig cfg = _configStore.Current;
            if (cfg.Enabled)
            {
                try
                {
                    _ = await _relayClient.PollOnceAsync(stoppingToken).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
            }

            int delaySec = Math.Clamp(cfg.PollIntervalSeconds, 5, 300);
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(delaySec), stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
        }
    }
}
