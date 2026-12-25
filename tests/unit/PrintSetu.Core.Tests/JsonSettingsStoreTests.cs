using PrintSetu.Contracts;

namespace PrintSetu.Core.Tests;

public sealed class JsonSettingsStoreTests : IDisposable
{
    private readonly string _tempDir;

    public JsonSettingsStoreTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"printsetu-core-tests-{Guid.NewGuid():N}");
    }

    [Fact]
    public async Task LoadOrCreateAsync_CreatesValidDefaultsWhenMissing()
    {
        using JsonSettingsStore store = new(_tempDir);

        var (settings, warnings) = await store.LoadOrCreateAsync();

        Assert.Empty(warnings);
        Assert.True(File.Exists(store.SettingsFilePath));
        Assert.Equal("127.0.0.1", settings.BindHost);
        Assert.Equal(24, settings.DocumentRetentionHours);
        Assert.False(settings.CloudEnabled);
        Assert.Equal(_tempDir, settings.DataDirectory);
    }

    [Fact]
    public async Task SaveAndReload_PersistsChangesAtomicallyWithoutTempLeftovers()
    {
        using JsonSettingsStore store = new(_tempDir);
        var (initial, _) = await store.LoadOrCreateAsync();

        LocalServiceSettings updated = initial with
        {
            ShopName = "Kaveri Copy Center",
            BindPort = 5155,
            DocumentRetentionHours = 12,
        };
        await store.SaveAsync(updated);

        using JsonSettingsStore reloadedStore = new(_tempDir);
        var (reloaded, warnings) = await reloadedStore.LoadOrCreateAsync();

        Assert.Empty(warnings);
        Assert.Equal("Kaveri Copy Center", reloaded.ShopName);
        Assert.Equal(5155, reloaded.BindPort);
        Assert.Equal(12, reloaded.DocumentRetentionHours);

        string configDir = Path.GetDirectoryName(store.SettingsFilePath)!;
        Assert.Empty(Directory.GetFiles(configDir, "*.tmp"));
    }

    [Fact]
    public async Task LoadOrCreateAsync_PreservesCorruptJsonAndRestoresDefaults()
    {
        using JsonSettingsStore store = new(_tempDir);
        string configDir = Path.GetDirectoryName(store.SettingsFilePath)!;
        Directory.CreateDirectory(configDir);
        await File.WriteAllTextAsync(store.SettingsFilePath, "{ not valid json !!!");

        var (settings, warnings) = await store.LoadOrCreateAsync();

        Assert.Single(warnings);
        Assert.Contains("unreadable", warnings[0], StringComparison.OrdinalIgnoreCase);
        Assert.Equal("127.0.0.1", settings.BindHost);

        string[] corruptBackups = Directory.GetFiles(configDir, "service-settings.json.corrupt.*");
        Assert.Single(corruptBackups);
        Assert.Equal("{ not valid json !!!", await File.ReadAllTextAsync(corruptBackups[0]));
    }

    [Fact]
    public async Task SaveAsync_RejectsInvalidSettings()
    {
        using JsonSettingsStore store = new(_tempDir);
        LocalServiceSettings bad = new() { BindHost = "0.0.0.0" };

        await Assert.ThrowsAsync<ArgumentException>(() => store.SaveAsync(bad));
    }

    [Fact]
    public void DiagnosticsProvider_BuildsAccurateHealthAndDiagnostics()
    {
        FixedTimeProvider clock = new(new DateTimeOffset(2026, 12, 25, 10, 0, 0, TimeSpan.Zero));
        ServiceDiagnosticsProvider provider = new("0.1.0-test", clock);
        clock.Advance(TimeSpan.FromSeconds(125));

        LocalServiceSettings settings = new();
        ServiceHealthSnapshot degradedHealth = provider.BuildHealth(settings);
        ServiceHealthSnapshot healthy = provider.BuildHealth(settings, databaseStatus: "ok", vaultStatus: "ok");
        DiagnosticsReport report = provider.BuildDiagnostics(settings, _tempDir, ["sample warning"]);

        Assert.Equal("degraded", degradedHealth.Status);
        Assert.Equal("ok", healthy.Status);
        Assert.Equal("ok", healthy.DatabaseStatus);
        Assert.Equal("ok", healthy.VaultStatus);
        Assert.Equal(125, healthy.UptimeSeconds);
        Assert.Equal("local-only", healthy.Mode);
        Assert.False(healthy.CloudEnabled);
        Assert.Equal(125, report.UptimeSeconds);
        Assert.Contains("sample warning", report.Warnings);
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    private sealed class FixedTimeProvider(DateTimeOffset startUtc) : TimeProvider
    {
        private DateTimeOffset _now = startUtc;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now = _now.Add(delta);
    }
}
