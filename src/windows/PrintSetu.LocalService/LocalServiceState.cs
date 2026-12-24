using PrintSetu.Contracts;
using PrintSetu.Core;

namespace PrintSetu.LocalService;

/// <summary>
/// Thread-safe runtime state holder for PrintSetu.LocalService.
/// </summary>
public sealed class LocalServiceState
{
    private readonly JsonSettingsStore _settingsStore;
    private readonly Lock _lock = new();
    private LocalServiceSettings _currentSettings;
    private readonly List<string> _startupWarnings;

    public LocalServiceState(
        JsonSettingsStore settingsStore,
        LocalServiceSettings initialSettings,
        IReadOnlyList<string> startupWarnings)
    {
        _settingsStore = settingsStore;
        _currentSettings = initialSettings;
        _startupWarnings = [.. startupWarnings];
    }

    public string DataDirectory => _settingsStore.DataDirectory;

    public LocalServiceSettings CurrentSettings
    {
        get
        {
            lock (_lock)
            {
                return _currentSettings;
            }
        }
    }

    public IReadOnlyList<string> StartupWarnings
    {
        get
        {
            lock (_lock)
            {
                return [.. _startupWarnings];
            }
        }
    }

    public async Task<(bool Ok, LocalServiceSettings? Settings, ApiError? Error)> UpdateSettingsAsync(
        UpdateLocalServiceSettingsRequest request,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        LocalServiceSettings candidate;
        lock (_lock)
        {
            candidate = SettingsValidator.ApplyUpdate(_currentSettings, request);
        }

        ValidationResult validation = SettingsValidator.Validate(candidate);
        if (!validation.IsValid)
        {
            return (
                false,
                null,
                new ApiError("invalid_settings", "Settings validation failed.", validation.Errors));
        }

        await _settingsStore.SaveAsync(candidate, cancellationToken).ConfigureAwait(false);

        lock (_lock)
        {
            _currentSettings = candidate;
        }

        return (true, candidate, null);
    }
}
