using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using PrintSetu.Contracts;
using PrintSetu.Core;

namespace PrintSetu.LocalService.Remote;

public sealed record RemotePrintPayload(
    string FileName,
    string ContentType,
    string FileBase64,
    int Copies = 1,
    string ColorMode = "bw",
    string Duplex = "simplex",
    string? Notes = null);

public sealed record RemotePollEnvelopeListResponse(
    string ShopId,
    int Count,
    IReadOnlyList<RemoteRelayEnvelope> Envelopes);

public sealed record RemotePollResult(
    int Fetched,
    int Accepted,
    int Rejected,
    string? ErrorMessage = null);

/// <summary>
/// Outbound-only HTTPS polling client for the zero-knowledge PrintSetu E2EE relay (ADR 0011).
/// Never opens inbound firewall ports. Decrypts envelopes locally with ECDH P-256 + AES-256-GCM,
/// stores sanitized files + metadata in &lt;DataDirectory&gt;/remote-inbox/, and acknowledges
/// deletion on the relay ONLY after durable local write succeeds.
/// </summary>
public sealed class HttpRemoteRelayClient : IRemoteRelayClient
{
    public const string DefaultRelayBaseUrl = "https://printsetu-relay-556215778605.asia-east1.run.app";
    public const string DefaultCustomerQrBaseUrl = "https://erskgaur2008-arch.github.io/PrintSetu/";

    private const int MaxDecodedFileBytes = 2 * 1024 * 1024;
    private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".pdf", ".jpg", ".jpeg", ".png", ".webp",
    };

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly HttpClient _httpClient;
    private readonly RelayConfigStore _configStore;
    private readonly TimeProvider _timeProvider;
    private readonly Lock _statusGate = new();
    private string _state = "disabled";
    private string? _lastError;
    private int _receivedCount;
    private DateTimeOffset? _lastPollUtc;

    public HttpRemoteRelayClient(
        HttpClient httpClient,
        RelayConfigStore configStore,
        TimeProvider? timeProvider = null)
    {
        _httpClient = httpClient;
        _configStore = configStore;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    public RemoteAccessStatusResponse GetStatus()
    {
        RemoteRelayConfig cfg = _configStore.Current;
        if (!cfg.Enabled)
        {
            return new RemoteAccessStatusResponse(
                Enabled: false,
                State: "disabled",
                RequiresOptionalCloud: true,
                ExternalNetworkVerified: false,
                Message: "Remote relay is disabled. Local Wi-Fi printing operates independently without cloud or internet.");
        }

        lock (_statusGate)
        {
            string msg = _state switch
            {
                "connected" => $"Connected to E2EE relay (shop: {cfg.ShopId}). Decrypted jobs received: {_receivedCount}.",
                "error" => $"Relay polling error: {_lastError ?? "Unknown error"}",
                _ => $"E2EE relay configured for shop '{cfg.ShopId}'. Waiting for first poll.",
            };
            return new RemoteAccessStatusResponse(
                Enabled: true,
                State: _state,
                RequiresOptionalCloud: true,
                ExternalNetworkVerified: _lastPollUtc is not null && _state == "connected",
                Message: msg);
        }
    }

    public RemoteRelayStatusSnapshot GetDetailedStatus()
    {
        RemoteRelayConfig cfg = _configStore.Current;
        string? qrUrl = string.IsNullOrWhiteSpace(cfg.ShopId)
            ? null
            : $"{DefaultCustomerQrBaseUrl}?relay={Uri.EscapeDataString(cfg.ShopId.Trim())}";

        if (!cfg.Enabled)
        {
            return new RemoteRelayStatusSnapshot(
                Enabled: false,
                State: "disabled",
                RelayBaseUrl: string.IsNullOrWhiteSpace(cfg.RelayBaseUrl) ? DefaultRelayBaseUrl : cfg.RelayBaseUrl,
                ShopId: cfg.ShopId,
                PublicKeySpkiBase64: null,
                CustomerQrUrl: qrUrl,
                PollIntervalSeconds: Math.Clamp(cfg.PollIntervalSeconds, 5, 300),
                ReceivedCount: 0,
                LastPollAtIso: null,
                LastError: null,
                Message: "Remote relay is disabled. Local Wi-Fi printing operates independently without cloud or internet.");
        }

        lock (_statusGate)
        {
            string msg = _state switch
            {
                "connected" => $"Connected to E2EE relay (shop: {cfg.ShopId}). Decrypted jobs received: {_receivedCount}.",
                "error" => $"Relay error: {_lastError ?? "Unknown error"}",
                _ => $"E2EE relay enabled for shop '{cfg.ShopId}'. Waiting for first poll.",
            };
            return new RemoteRelayStatusSnapshot(
                Enabled: true,
                State: _state,
                RelayBaseUrl: cfg.RelayBaseUrl,
                ShopId: cfg.ShopId,
                PublicKeySpkiBase64: cfg.PublicKeySpkiBase64,
                CustomerQrUrl: qrUrl,
                PollIntervalSeconds: Math.Clamp(cfg.PollIntervalSeconds, 5, 300),
                ReceivedCount: _receivedCount,
                LastPollAtIso: _lastPollUtc?.UtcDateTime.ToString("O"),
                LastError: _lastError,
                Message: msg);
        }
    }

    public async Task<(bool Ok, RemoteRelayStatusSnapshot Snapshot, ApiError? Error)> EnableAndRegisterAsync(
        EnableRemoteRelayRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        string shopId = (request.ShopId ?? string.Empty).Trim();
        string token = (request.ShopToken ?? string.Empty).Trim();
        int pollSeconds = Math.Clamp(request.PollIntervalSeconds, 5, 300);

        if (shopId.Length is < 3 or > 80 || !shopId.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
        {
            return (false, GetDetailedStatus(), new ApiError("invalid_shop_id", "Shop ID must be 3–80 letters, numbers, '-' or '_'."));
        }

        if (token.Length < 24)
        {
            return (false, GetDetailedStatus(), new ApiError("invalid_token", "Shop Relay Token must be at least 24 characters (copy it from Super Admin)."));
        }

        string baseUrl;
        try
        {
            baseUrl = RelayConfigStore.NormalizeAndValidateBaseUrl(
                string.IsNullOrWhiteSpace(request.RelayBaseUrl) ? DefaultRelayBaseUrl : request.RelayBaseUrl);
        }
        catch (ArgumentException ex)
        {
            return (false, GetDetailedStatus(), new ApiError("invalid_url", ex.Message));
        }

        RemoteRelayConfig existing = _configStore.Current;
        string privB64;
        string pubB64;
        if (string.Equals(existing.ShopId, shopId, StringComparison.Ordinal) &&
            !string.IsNullOrWhiteSpace(existing.PrivateKeyPkcs8Base64) &&
            !string.IsNullOrWhiteSpace(existing.PublicKeySpkiBase64))
        {
            privB64 = existing.PrivateKeyPkcs8Base64;
            pubB64 = existing.PublicKeySpkiBase64;
        }
        else
        {
            (privB64, pubB64) = RelayConfigStore.GenerateKeyPair();
        }

        try
        {
            using HttpRequestMessage regReq = new(
                HttpMethod.Post,
                $"{baseUrl}/api/v1/shop/{Uri.EscapeDataString(shopId)}/register-key")
            {
                Content = JsonContent.Create(new { publicKeySpkiBase64 = pubB64 }, options: JsonOptions),
            };
            regReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

            using HttpResponseMessage resp = await _httpClient.SendAsync(regReq, cancellationToken).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                string errMsg = await ReadRelayErrorAsync(resp, cancellationToken).ConfigureAwait(false);
                SetStatus("error", errMsg);
                return (false, GetDetailedStatus(), new ApiError("register_key_failed", errMsg));
            }
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            const string msg = "Timed out contacting the 4G/5G relay server.";
            SetStatus("error", msg);
            return (false, GetDetailedStatus(), new ApiError("timeout", msg));
        }
        catch (HttpRequestException ex)
        {
            string msg = $"Could not reach 4G/5G relay ({ex.Message}).";
            SetStatus("error", msg);
            return (false, GetDetailedStatus(), new ApiError("unreachable", msg));
        }

        RemoteRelayConfig saved = new(
            Enabled: true,
            RelayBaseUrl: baseUrl,
            ShopId: shopId,
            ShopToken: token,
            PrivateKeyPkcs8Base64: privB64,
            PublicKeySpkiBase64: pubB64,
            PollIntervalSeconds: pollSeconds);

        await _configStore.SaveAsync(saved, cancellationToken).ConfigureAwait(false);
        lock (_statusGate)
        {
            _state = "configured";
            _lastError = null;
        }

        // Perform an immediate poll so the badge turns Connected right away.
        _ = await PollOnceAsync(cancellationToken).ConfigureAwait(false);
        return (true, GetDetailedStatus(), null);
    }

    public async Task<RemoteRelayStatusSnapshot> DisableAsync(CancellationToken cancellationToken = default)
    {
        RemoteRelayConfig existing = _configStore.Current;
        RemoteRelayConfig disabled = existing with
        {
            Enabled = false,
            ShopToken = null,
        };
        await _configStore.SaveAsync(disabled, cancellationToken).ConfigureAwait(false);
        lock (_statusGate)
        {
            _state = "disabled";
            _lastError = null;
            _receivedCount = 0;
            _lastPollUtc = null;
        }

        return GetDetailedStatus();
    }

    private static async Task<string> ReadRelayErrorAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            RelayErrorBody? body = await response.Content.ReadFromJsonAsync<RelayErrorBody>(JsonOptions, cancellationToken).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(body?.Error))
            {
                return body.Error;
            }
        }
        catch (Exception)
        {
            // Fall through to status code description.
        }

        return $"Relay returned HTTP {(int)response.StatusCode}.";
    }

    private sealed record RelayErrorBody(string? Error);

    public async Task<RemotePollResult> PollOnceAsync(CancellationToken cancellationToken = default)
    {
        RemoteRelayConfig cfg = _configStore.Current;
        if (!cfg.Enabled)
        {
            return new RemotePollResult(0, 0, 0);
        }

        string baseUrl;
        try
        {
            RelayConfigStore.ValidateConfig(cfg);
            baseUrl = RelayConfigStore.NormalizeAndValidateBaseUrl(cfg.RelayBaseUrl);
        }
        catch (ArgumentException ex)
        {
            SetStatus("error", ex.Message);
            return new RemotePollResult(0, 0, 0, ex.Message);
        }

        string shopId = cfg.ShopId!.Trim();
        string token = cfg.ShopToken!.Trim();

        using HttpRequestMessage req = new(HttpMethod.Get, $"{baseUrl}/api/v1/shop/{Uri.EscapeDataString(shopId)}/envelopes");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

        RemotePollEnvelopeListResponse? list;
        try
        {
            using HttpResponseMessage resp = await _httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                string err = $"Relay returned HTTP {(int)resp.StatusCode}.";
                SetStatus("error", err);
                return new RemotePollResult(0, 0, 0, err);
            }

            list = await resp.Content.ReadFromJsonAsync<RemotePollEnvelopeListResponse>(JsonOptions, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            if (cancellationToken.IsCancellationRequested)
            {
                throw;
            }

            SetStatus("error", ex.Message);
            return new RemotePollResult(0, 0, 0, ex.Message);
        }

        IReadOnlyList<RemoteRelayEnvelope> envelopes = list?.Envelopes ?? [];
        if (envelopes.Count == 0)
        {
            SetStatus("connected", null);
            return new RemotePollResult(0, 0, 0);
        }

        using ECDiffieHellman privateKey = ECDiffieHellman.Create();
        try
        {
            privateKey.ImportPkcs8PrivateKey(Convert.FromBase64String(cfg.PrivateKeyPkcs8Base64!), out _);
        }
        catch (Exception ex) when (ex is FormatException or CryptographicException)
        {
            SetStatus("error", "Stored relay private key is invalid.");
            return new RemotePollResult(envelopes.Count, 0, envelopes.Count, "Stored relay private key is invalid.");
        }

        int accepted = 0;
        int rejected = 0;

        foreach (RemoteRelayEnvelope envelope in envelopes)
        {
            bool saved = await ProcessEnvelopeAsync(envelope, privateKey, shopId, cancellationToken).ConfigureAwait(false);
            if (saved)
            {
                accepted++;
                await AckEnvelopeAsync(baseUrl, shopId, token, envelope.EnvelopeId, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                rejected++;
            }
        }

        lock (_statusGate)
        {
            _receivedCount += accepted;
        }

        SetStatus("connected", null);
        return new RemotePollResult(envelopes.Count, accepted, rejected);
    }

    private async Task<bool> ProcessEnvelopeAsync(
        RemoteRelayEnvelope envelope,
        ECDiffieHellman privateKey,
        string expectedShopId,
        CancellationToken cancellationToken)
    {
        var (ok, plaintext, _, _) = RemoteEnvelopeCrypto.Decrypt(
            envelope,
            privateKey,
            expectedShopId,
            maxClockSkewSeconds: 300,
            timeProvider: _timeProvider);

        if (!ok || plaintext is null)
        {
            return false;
        }

        try
        {
            RemotePrintPayload? payload = JsonSerializer.Deserialize<RemotePrintPayload>(plaintext, JsonOptions);
            if (payload is null || string.IsNullOrWhiteSpace(payload.FileBase64))
            {
                return false;
            }

            byte[] fileBytes = Convert.FromBase64String(payload.FileBase64);
            if (fileBytes.Length == 0 || fileBytes.Length > MaxDecodedFileBytes)
            {
                return false;
            }

            string safeEnvId = SanitizeToken(envelope.EnvelopeId);
            string safeFileName = SanitizeFileName(payload.FileName);
            Directory.CreateDirectory(_configStore.InboxDirectory);

            string dataPath = Path.Combine(_configStore.InboxDirectory, $"{safeEnvId}_{safeFileName}");
            string metaPath = Path.Combine(_configStore.InboxDirectory, $"{safeEnvId}.json");

            if (!File.Exists(dataPath))
            {
                string tmpData = $"{dataPath}.tmp";
                await File.WriteAllBytesAsync(tmpData, fileBytes, cancellationToken).ConfigureAwait(false);
                File.Move(tmpData, dataPath, overwrite: false);
            }

            if (!File.Exists(metaPath))
            {
                string metaJson = JsonSerializer.Serialize(new
                {
                    envelopeId = envelope.EnvelopeId,
                    shopId = expectedShopId,
                    savedFile = Path.GetFileName(dataPath),
                    originalFileName = safeFileName,
                    contentType = payload.ContentType,
                    copies = Math.Clamp(payload.Copies, 1, 50),
                    colorMode = string.Equals(payload.ColorMode, "color", StringComparison.OrdinalIgnoreCase) ? "color" : "bw",
                    duplex = string.Equals(payload.Duplex, "duplex", StringComparison.OrdinalIgnoreCase) ? "duplex" : "simplex",
                    notes = string.IsNullOrWhiteSpace(payload.Notes) ? null : payload.Notes.Trim()[..Math.Min(200, payload.Notes.Trim().Length)],
                    receivedAtUtc = _timeProvider.GetUtcNow().ToString("O"),
                }, JsonOptions);
                string tmpMeta = $"{metaPath}.tmp";
                await File.WriteAllTextAsync(tmpMeta, metaJson, cancellationToken).ConfigureAwait(false);
                File.Move(tmpMeta, metaPath, overwrite: false);
            }

            return true;
        }
        catch (Exception ex) when (ex is JsonException or FormatException or IOException)
        {
            return false;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }

    private async Task AckEnvelopeAsync(
        string baseUrl,
        string shopId,
        string token,
        string envelopeId,
        CancellationToken cancellationToken)
    {
        try
        {
            using HttpRequestMessage ackReq = new(
                HttpMethod.Post,
                $"{baseUrl}/api/v1/shop/{Uri.EscapeDataString(shopId)}/envelopes/{Uri.EscapeDataString(envelopeId)}/ack");
            ackReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using HttpResponseMessage _ = await _httpClient.SendAsync(ackReq, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            // Non-fatal: local copy is already safely written; relay TTL purges or next ack is idempotent.
        }
    }

    private void SetStatus(string state, string? error)
    {
        lock (_statusGate)
        {
            _state = state;
            _lastError = error;
            _lastPollUtc = _timeProvider.GetUtcNow();
        }
    }

    private static string SanitizeToken(string raw)
    {
        char[] chars = raw.Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_').Take(64).ToArray();
        return chars.Length == 0 ? "env" : new string(chars);
    }

    public static string SanitizeFileName(string? rawName)
    {
        string baseName = Path.GetFileName((rawName ?? "document.pdf").Replace('\\', '/'));
        string ext = Path.GetExtension(baseName);
        if (!AllowedExtensions.Contains(ext))
        {
            ext = ".bin";
        }

        string stem = Path.GetFileNameWithoutExtension(baseName);
        char[] safeStemChars = stem.Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.').Take(60).ToArray();
        string safeStem = safeStemChars.Length == 0 ? "remote-job" : new string(safeStemChars);
        return $"{safeStem}{ext.ToLowerInvariant()}";
    }
}
