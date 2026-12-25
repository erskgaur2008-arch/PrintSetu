using PrintSetu.Contracts;

namespace PrintSetu.LocalService.Remote;

/// <summary>
/// Outbound-only remote relay adapter interface (ADR 0011).
/// Local printing never depends on this interface being enabled or connected.
/// </summary>
public interface IRemoteRelayClient
{
    RemoteAccessStatusResponse GetStatus();
}

/// <summary>
/// Default cloud-off adapter guaranteeing zero outbound relay traffic and honest status reporting
/// until a dedicated PrintSetu-owned relay endpoint is deployed and verified from an external network.
/// </summary>
public sealed class DisabledRemoteRelayClient : IRemoteRelayClient
{
    public RemoteAccessStatusResponse GetStatus() => new(
        Enabled: false,
        State: "disabled",
        RequiresOptionalCloud: true,
        ExternalNetworkVerified: false,
        Message: "Remote relay is disabled. Local Wi-Fi printing operates independently without cloud or internet.");
}
