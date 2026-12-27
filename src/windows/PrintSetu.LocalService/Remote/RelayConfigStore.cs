using System.Security.Cryptography;
using System.Text.Json;

namespace PrintSetu.LocalService.Remote;

/// <summary>
/// Optional local configuration for outbound-only 4G/5G E2EE remote relay polling.
/// Stored at &lt;DataDirectory&gt;/remote-relay.json. Disabled by default so local Wi-Fi
/// printing sends zero outbound relay traffic unless explicitly configured.
/// </summary>
public sealed record RemoteRelayConfig(
    bool Enabled = false,
    string? RelayBaseUrl = null,
    string? ShopId = null,
    string? ShopToken = null,
    string? PrivateKeyPkcs8Base64 = null,
    string? PublicKeySpkiBase64 = null,
    int PollIntervalSeconds = 15);

public sealed class RelayConfigStore
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true,
    };

    private readonly string _configPath;
    private readonly Lock _gate = new();
    private RemoteRelayConfig _current = new();

    public RelayConfigStore(string dataDirectory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        DataDirectory = Path.GetFullPath(dataDirectory);
        _configPath = Path.Combine(DataDirectory, "remote-relay.json");
        InboxDirectory = Path.Combine(DataDirectory, "remote-inbox");
    }

    public string DataDirectory { get; }
    public string InboxDirectory { get; }

    public RemoteRelayConfig Current
    {
        get
        {
            lock (_gate)
            {
                return _current;
            }
        }
    }

    public async Task<RemoteRelayConfig> LoadAsync(CancellationToken cancellationToken = default)
    {
        if (!File.Exists(_configPath))
        {
            return Current;
        }

        string json = await File.ReadAllTextAsync(_configPath, cancellationToken).ConfigureAwait(false);
        RemoteRelayConfig? parsed = JsonSerializer.Deserialize<RemoteRelayConfig>(json, JsonOptions);
        if (parsed is not null)
        {
            lock (_gate)
            {
                _current = parsed;
            }
        }

        return Current;
    }

    public async Task SaveAsync(RemoteRelayConfig config, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(config);
        ValidateConfig(config);
        Directory.CreateDirectory(DataDirectory);
        string tmp = $"{_configPath}.tmp";
        string json = JsonSerializer.Serialize(config, JsonOptions);
        await File.WriteAllTextAsync(tmp, json, cancellationToken).ConfigureAwait(false);
        File.Move(tmp, _configPath, overwrite: true);
        lock (_gate)
        {
            _current = config;
        }
    }

    public static (string PrivateKeyPkcs8Base64, string PublicKeySpkiBase64) GenerateKeyPair()
    {
        using ECDiffieHellman ecdh = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        return (
            Convert.ToBase64String(ecdh.ExportPkcs8PrivateKey()),
            Convert.ToBase64String(ecdh.ExportSubjectPublicKeyInfo()));
    }

    public static string NormalizeAndValidateBaseUrl(string? rawUrl)
    {
        string trimmed = (rawUrl ?? string.Empty).Trim().TrimEnd('/');
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out Uri? uri))
        {
            throw new ArgumentException("Relay URL must be a valid absolute https:// URL.");
        }

        bool isLocalHttp = string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
            (string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase));

        if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase) && !isLocalHttp)
        {
            throw new ArgumentException("Relay URL must use https:// (plain http:// is forbidden except localhost testing).");
        }

        return uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
    }

    public static void ValidateConfig(RemoteRelayConfig config)
    {
        ArgumentNullException.ThrowIfNull(config);
        if (!config.Enabled)
        {
            return;
        }

        _ = NormalizeAndValidateBaseUrl(config.RelayBaseUrl);
        if (string.IsNullOrWhiteSpace(config.ShopId) || config.ShopId.Trim().Length < 3)
        {
            throw new ArgumentException("ShopId must be at least 3 characters.");
        }

        if (string.IsNullOrWhiteSpace(config.ShopToken) || config.ShopToken.Trim().Length < 24)
        {
            throw new ArgumentException("ShopToken must be at least 24 characters.");
        }

        if (string.IsNullOrWhiteSpace(config.PrivateKeyPkcs8Base64))
        {
            throw new ArgumentException("PrivateKeyPkcs8Base64 is required when remote relay is enabled.");
        }
    }
}
