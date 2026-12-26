using System.Text.Json;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Crash-safe atomic persistence for PC-to-Cloud Shop Dashboard sync credentials.
/// Stores only a scoped PSYN_ sync token (never the shop's plaintext password).
/// </summary>
public sealed class PcSyncStore : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _filePath;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private PersistedPcSyncState? _cached;

    public PcSyncStore(string dataDirectory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        DataDirectory = Path.GetFullPath(dataDirectory);
        _filePath = PrintSetuPaths.GetPcSyncFilePath(DataDirectory);
    }

    public string DataDirectory { get; }

    public string FilePath => _filePath;

    public async Task<PcSyncStatusSnapshot> LoadAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            _cached = await ReadFromDiskAsync(cancellationToken).ConfigureAwait(false);
            return BuildSnapshot(_cached);
        }
        finally
        {
            _gate.Release();
        }
    }

    public PcSyncStatusSnapshot GetStatusSnapshot() => BuildSnapshot(_cached);

    public (string CloudBaseUrl, string SyncToken, string MachineName)? GetActiveLink()
    {
        PersistedPcSyncState? cur = _cached;
        if (cur is null || string.IsNullOrWhiteSpace(cur.SyncToken))
        {
            return null;
        }

        return (cur.CloudBaseUrl, cur.SyncToken, cur.MachineName);
    }

    public async Task<PcSyncStatusSnapshot> SaveLinkAsync(
        string cloudBaseUrl,
        string syncToken,
        string shopId,
        string shopSlug,
        string shopName,
        string loginId,
        string machineName,
        CancellationToken cancellationToken = default)
    {
        string safeBaseUrl = ShopLicenseStore.ValidateAndNormalizeCloudBaseUrl(cloudBaseUrl);
        PersistedPcSyncState next = new(
            CloudBaseUrl: safeBaseUrl,
            SyncToken: syncToken.Trim(),
            ShopId: shopId.Trim(),
            ShopSlug: shopSlug.Trim(),
            ShopName: shopName.Trim(),
            LoginId: loginId.Trim().ToLowerInvariant(),
            MachineName: string.IsNullOrWhiteSpace(machineName) ? Environment.MachineName : machineName.Trim(),
            LastSyncedAtIso: null,
            LastError: null);

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await WriteAtomicAsync(next, cancellationToken).ConfigureAwait(false);
            _cached = next;
            return BuildSnapshot(next);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task RecordSyncResultAsync(
        bool ok,
        string? syncedAtIso,
        string? errorMessage,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_cached is null)
            {
                return;
            }

            PersistedPcSyncState next = _cached with
            {
                LastSyncedAtIso = ok && !string.IsNullOrWhiteSpace(syncedAtIso) ? syncedAtIso : _cached.LastSyncedAtIso,
                LastError = ok ? null : errorMessage,
            };

            await WriteAtomicAsync(next, cancellationToken).ConfigureAwait(false);
            _cached = next;
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<PcSyncStatusSnapshot> ClearAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            _cached = null;
            if (File.Exists(_filePath))
            {
                File.Delete(_filePath);
            }

            return BuildSnapshot(null);
        }
        finally
        {
            _gate.Release();
        }
    }

    public void Dispose() => _gate.Dispose();

    private static PcSyncStatusSnapshot BuildSnapshot(PersistedPcSyncState? state)
    {
        if (state is null || string.IsNullOrWhiteSpace(state.SyncToken))
        {
            return new PcSyncStatusSnapshot(
                IsLinked: false,
                CloudBaseUrl: ShopLicenseStore.DefaultCloudBaseUrl,
                ShopId: string.Empty,
                ShopSlug: string.Empty,
                ShopName: string.Empty,
                LoginId: string.Empty,
                MachineName: Environment.MachineName,
                LastSyncedAtIso: null,
                LastError: null,
                Message: "Not linked. Enter your Shop Login ID and password to sync queue, printers, and daily revenue to your Shop Dashboard.");
        }

        string msg = !string.IsNullOrWhiteSpace(state.LastError)
            ? $"Last sync failed: {state.LastError}"
            : !string.IsNullOrWhiteSpace(state.LastSyncedAtIso)
                ? $"Synced with Shop Dashboard at {state.LastSyncedAtIso}."
                : "Linked. Waiting for first sync push.";

        return new PcSyncStatusSnapshot(
            IsLinked: true,
            CloudBaseUrl: state.CloudBaseUrl,
            ShopId: state.ShopId,
            ShopSlug: state.ShopSlug,
            ShopName: state.ShopName,
            LoginId: state.LoginId,
            MachineName: state.MachineName,
            LastSyncedAtIso: state.LastSyncedAtIso,
            LastError: state.LastError,
            Message: msg);
    }

    private async Task<PersistedPcSyncState?> ReadFromDiskAsync(CancellationToken cancellationToken)
    {
        if (!File.Exists(_filePath))
        {
            return null;
        }

        try
        {
            await using FileStream stream = File.OpenRead(_filePath);
            return await JsonSerializer.DeserializeAsync<PersistedPcSyncState>(stream, JsonOptions, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is JsonException or IOException)
        {
            return null;
        }
    }

    private async Task WriteAtomicAsync(PersistedPcSyncState state, CancellationToken cancellationToken)
    {
        string dir = Path.GetDirectoryName(_filePath)!;
        Directory.CreateDirectory(dir);
        string tmp = $"{_filePath}.tmp";
        await using (FileStream stream = new(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            await JsonSerializer.SerializeAsync(stream, state, JsonOptions, cancellationToken).ConfigureAwait(false);
            await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
        }

        File.Move(tmp, _filePath, overwrite: true);
    }

    private sealed record PersistedPcSyncState(
        string CloudBaseUrl,
        string SyncToken,
        string ShopId,
        string ShopSlug,
        string ShopName,
        string LoginId,
        string MachineName,
        string? LastSyncedAtIso,
        string? LastError);
}
