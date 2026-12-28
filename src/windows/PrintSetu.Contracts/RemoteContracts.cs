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

/// <summary>
/// One-click request from PrintSetu.Desktop to generate/reuse a local ECDH P-256 keypair,
/// register the public key with the relay using the shop's PRLY_ token, and start polling.
/// </summary>
public sealed record EnableRemoteRelayRequest(
    string ShopId,
    string ShopToken,
    string? RelayBaseUrl = null,
    int PollIntervalSeconds = 15);

/// <summary>
/// Detailed local 4G/5G remote relay status exposed over Named Pipe IPC (never exposes private key or token).
/// </summary>
public sealed record RemoteRelayStatusSnapshot(
    bool Enabled,
    string State,
    string? RelayBaseUrl,
    string? ShopId,
    string? PublicKeySpkiBase64,
    string? CustomerQrUrl,
    int PollIntervalSeconds,
    int ReceivedCount,
    string? LastPollAtIso,
    string? LastError,
    string Message);

/// <summary>A file received over the relay and waiting in the shop PC's inbox.</summary>
public sealed record RemoteInboxItem(
    string Id,
    string FileName,
    long SizeBytes,
    int Copies,
    string ColorMode,
    string Duplex,
    string? Notes,
    string ReceivedAtUtc);

public sealed record RemoteInboxFileRequest(string Id);

public sealed record RemoteInboxFileContent(string Id, string FileName, string FileBase64);
