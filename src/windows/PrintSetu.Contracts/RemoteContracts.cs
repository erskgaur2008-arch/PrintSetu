namespace PrintSetu.Contracts;

/// <summary>
/// Configuration for optional outbound-only remote relay connectivity (ADR 0011).
/// Disabled by default; never opens inbound ports on the shop PC.
/// </summary>
public sealed record RemoteRelaySettings(
    bool Enabled = false,
    string? RelayWebSocketUrl = null,
    int MaxClockSkewSeconds = 300,
    int MaxEnvelopeBytes = 30 * 1024 * 1024);

/// <summary>
/// End-to-end encrypted envelope relayed over outbound WSS/HTTPS (ADR 0011).
/// The relay server sees only ciphertext and routing metadata — never plaintext documents.
/// </summary>
public sealed record RemoteRelayEnvelope(
    string Format,
    string EnvelopeId,
    string ShopId,
    long TimestampMs,
    string NonceBase64,
    string EphemeralSenderPublicKeySpkiBase64,
    string TagBase64,
    string CiphertextBase64);

/// <summary>
/// Honest operational status for remote connectivity.
/// </summary>
public sealed record RemoteAccessStatusResponse(
    bool Enabled,
    string State,
    bool RequiresOptionalCloud,
    bool ExternalNetworkVerified,
    string Message);

public sealed record EnableRemoteRelayRequest(
    string RelayBaseUrl,
    string ShopId,
    string ShopToken,
    int PollIntervalSeconds = 15);
