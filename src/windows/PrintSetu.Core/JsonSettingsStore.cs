using System.Globalization;
using System.Text.Json;
using PrintSetu.Contracts;

namespace PrintSetu.Core;

/// <summary>
/// Resolves default PrintSetu local data directory locations per platform.
/// </summary>
public static class PrintSetuPaths
{
    public static string GetDefaultDataDirectory()
    {
        if (OperatingSystem.IsWindows())
        {
            string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            return Path.Combine(programData, "PrintSetu");
        }

        string? xdg = Environment.GetEnvironmentVariable("XDG_DATA_HOME");
        if (!string.IsNullOrWhiteSpace(xdg))
        {
            return Path.Combine(xdg, "printsetu");
        }

        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        return Path.Combine(home, ".local", "share", "printsetu");
    }

    public static string GetSettingsFilePath(string dataDirectory) =>
        Path.Combine(dataDirectory, "config", "service-settings.json");

    public static string GetLicenseFilePath(string dataDirectory) =>
        Path.Combine(dataDirectory, "config", "license-activation.json");

    public static string GetPcSyncFilePath(string dataDirectory) =>
        Path.Combine(dataDirectory, "config", "pc-sync.json");

    public static string GetDatabaseFilePath(string dataDirectory) =>
        Path.Combine(dataDirectory, "data", "printsetu.db");

    public static string GetVaultDirectory(string dataDirectory) =>
        Path.Combine(dataDirectory, "vault");

    public static string GetBackupDirectory(string dataDirectory) =>
        Path.Combine(dataDirectory, "backups");
}

/// <summary>
/// Atomic, crash-safe JSON persistence for LocalServiceSettings.
/// Preserves corrupt files by moving them aside instead of silently discarding them.
/// </summary>
public sealed class JsonSettingsStore : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _settingsPath;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public JsonSettingsStore(string dataDirectory)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(dataDirectory);
        DataDirectory = Path.GetFullPath(dataDirectory);
        _settingsPath = PrintSetuPaths.GetSettingsFilePath(DataDirectory);
    }

    public string DataDirectory { get; }

    public string SettingsFilePath => _settingsPath;

    public async Task<(LocalServiceSettings Settings, IReadOnlyList<string> Warnings)> LoadOrCreateAsync(
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            List<string> warnings = [];
            string directory = Path.GetDirectoryName(_settingsPath)!;
            Directory.CreateDirectory(directory);

            if (!File.Exists(_settingsPath))
            {
                LocalServiceSettings defaults = new()
                {
                    DataDirectory = DataDirectory,
                };
                await WriteAtomicInternalAsync(defaults, cancellationToken).ConfigureAwait(false);
                return (defaults, warnings);
            }

            try
            {
                string raw = await File.ReadAllTextAsync(_settingsPath, cancellationToken).ConfigureAwait(false);
                LocalServiceSettings? parsed = JsonSerializer.Deserialize<LocalServiceSettings>(raw, JsonOptions);
                if (parsed is null)
                {
                    throw new JsonException("Settings file deserialized to null.");
                }

                LocalServiceSettings normalized = parsed with
                {
                    DataDirectory = string.IsNullOrWhiteSpace(parsed.DataDirectory) ? DataDirectory : parsed.DataDirectory,
                };

                ValidationResult validation = SettingsValidator.Validate(normalized);
                if (!validation.IsValid)
                {
                    string backupPath = MoveCorruptFileAside();
                    warnings.Add($"Existing settings failed validation ({string.Join("; ", validation.Errors.Values)}). Moved aside to '{Path.GetFileName(backupPath)}' and restored safe defaults.");
                    LocalServiceSettings defaults = new() { DataDirectory = DataDirectory };
                    await WriteAtomicInternalAsync(defaults, cancellationToken).ConfigureAwait(false);
                    return (defaults, warnings);
                }

                return (normalized, warnings);
            }
            catch (JsonException ex)
            {
                string backupPath = MoveCorruptFileAside();
                warnings.Add($"Existing settings JSON was unreadable ({ex.Message}). Preserved at '{Path.GetFileName(backupPath)}' and restored safe defaults.");
                LocalServiceSettings defaults = new() { DataDirectory = DataDirectory };
                await WriteAtomicInternalAsync(defaults, cancellationToken).ConfigureAwait(false);
                return (defaults, warnings);
            }
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task SaveAsync(LocalServiceSettings settings, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(settings);

        ValidationResult validation = SettingsValidator.Validate(settings);
        if (!validation.IsValid)
        {
            throw new ArgumentException(
                $"Invalid settings: {string.Join("; ", validation.Errors.Values)}",
                nameof(settings));
        }

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await WriteAtomicInternalAsync(settings, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _gate.Release();
        }
    }

    public void Dispose()
    {
        _gate.Dispose();
    }

    private string MoveCorruptFileAside()
    {
        string timestamp = DateTimeOffset.UtcNow.ToString("yyyyMMddHHmmssfff", CultureInfo.InvariantCulture);
        string backupPath = $"{_settingsPath}.corrupt.{timestamp}";
        File.Move(_settingsPath, backupPath, overwrite: true);
        return backupPath;
    }

    private async Task WriteAtomicInternalAsync(LocalServiceSettings settings, CancellationToken cancellationToken)
    {
        string directory = Path.GetDirectoryName(_settingsPath)!;
        Directory.CreateDirectory(directory);

        string tempPath = Path.Combine(directory, $".{Path.GetFileName(_settingsPath)}.{Guid.NewGuid():N}.tmp");
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(settings, JsonOptions);

        try
        {
            await using (FileStream fs = new(
                tempPath,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                bufferSize: 4096,
                useAsync: true))
            {
                await fs.WriteAsync(payload, cancellationToken).ConfigureAwait(false);
                await fs.FlushAsync(cancellationToken).ConfigureAwait(false);
                fs.Flush(flushToDisk: true);
            }

            File.Move(tempPath, _settingsPath, overwrite: true);
        }
        catch
        {
            if (File.Exists(tempPath))
            {
                try
                {
                    File.Delete(tempPath);
                }
                catch
                {
                    // Best-effort cleanup of orphaned temp file.
                }
            }
            throw;
        }
    }
}
