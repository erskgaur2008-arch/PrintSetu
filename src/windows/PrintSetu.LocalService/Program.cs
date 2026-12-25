using System.Net;
using System.Reflection;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.Data;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Backup;
using PrintSetu.Data.Jobs;
using PrintSetu.Data.Storage;
using PrintSetu.LocalService;
using PrintSetu.Printing;

var builder = WebApplication.CreateBuilder(args);

// Support running natively as a Windows Service when installed on Windows (no-op on Linux/interactive runs).
builder.Host.UseWindowsService(options =>
{
    options.ServiceName = "PrintSetu.LocalService";
});

string dataDirectory = builder.Configuration["PrintSetu:DataDirectory"]
    ?? PrintSetuPaths.GetDefaultDataDirectory();

using JsonSettingsStore settingsStore = new(dataDirectory);
var (settings, startupWarnings) = await settingsStore.LoadOrCreateAsync();

// Allow explicit config overrides for isolated test hosts (must still pass loopback validation).
string? overrideHost = builder.Configuration["PrintSetu:BindHost"];
string? overridePort = builder.Configuration["PrintSetu:BindPort"];
string? overridePipe = builder.Configuration["PrintSetu:PipeName"];
bool disablePipe = string.Equals(builder.Configuration["PrintSetu:DisablePipeListener"], "true", StringComparison.OrdinalIgnoreCase);

if (!string.IsNullOrWhiteSpace(overrideHost) ||
    !string.IsNullOrWhiteSpace(overridePort) ||
    !string.IsNullOrWhiteSpace(overridePipe))
{
    settings = settings with
    {
        BindHost = string.IsNullOrWhiteSpace(overrideHost) ? settings.BindHost : overrideHost,
        BindPort = int.TryParse(overridePort, out int parsedPort) ? parsedPort : settings.BindPort,
        PipeName = string.IsNullOrWhiteSpace(overridePipe) ? settings.PipeName : overridePipe,
    };
}

ValidationResult validation = SettingsValidator.Validate(settings);
if (!validation.IsValid)
{
    throw new InvalidOperationException(
        $"PrintSetu.LocalService refused to start due to invalid configuration: {string.Join("; ", validation.Errors.Values)}");
}

string serviceVersion = typeof(Program).Assembly
    .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
    ?? "0.1.0";

string dbPath = PrintSetuPaths.GetDatabaseFilePath(settingsStore.DataDirectory);
string vaultPath = PrintSetuPaths.GetVaultDirectory(settingsStore.DataDirectory);
Directory.CreateDirectory(Path.GetDirectoryName(dbPath)!);

LocalServiceState serviceState = new(settingsStore, settings, startupWarnings);
ServiceDiagnosticsProvider diagnosticsProvider = new(serviceVersion);
DocumentVault documentVault = new(vaultPath);

builder.Services.AddSingleton(settingsStore);
builder.Services.AddSingleton(serviceState);
builder.Services.AddSingleton(diagnosticsProvider);
builder.Services.AddSingleton(documentVault);
builder.Services.AddSingleton<IPrintProvider>(_ => PrintProviderFactory.CreateDefault());
builder.Services.AddSingleton<SqlitePragmaInterceptor>();
builder.Services.AddDbContext<PrintSetuDbContext>((sp, options) =>
{
    options.UseSqlite($"Data Source={dbPath}")
        .AddInterceptors(sp.GetRequiredService<SqlitePragmaInterceptor>());
});
builder.Services.AddScoped<AuditLogger>();
builder.Services.AddScoped<RetentionService>();
builder.Services.AddScoped<EncryptedBackupService>();
builder.Services.AddScoped<JobEngine>();
builder.Services.AddSingleton<IpcCommandDispatcher>();

if (!disablePipe)
{
    builder.Services.AddHostedService<IpcNamedPipeHostedService>();
}

// Enforce loopback-only Kestrel binding in Phase 2–5 unless running inside TestServer.
if (!string.Equals(builder.Configuration["PrintSetu:UseConfiguredUrls"], "false", StringComparison.OrdinalIgnoreCase))
{
    IPAddress bindIp = IPAddress.Parse(settings.BindHost);
    builder.WebHost.ConfigureKestrel(options =>
    {
        options.Limits.MaxRequestBodySize = settings.MaxUploadBytes;
        options.Listen(bindIp, settings.BindPort);
    });
}

var app = builder.Build();

// Initialize SQLite migrations, integrity check, vault root directory, and crash recovery.
using (IServiceScope scope = app.Services.CreateScope())
{
    PrintSetuDbContext db = scope.ServiceProvider.GetRequiredService<PrintSetuDbContext>();
    await db.Database.MigrateAsync();
    var (dbOk, dbMsg) = await db.RunIntegrityCheckAsync();
    string dbStatus = dbOk ? "ok" : $"integrity_error: {dbMsg}";

    string vaultStatus;
    try
    {
        documentVault.EnsureInitialized();
        vaultStatus = "ok";
    }
    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
    {
        vaultStatus = $"error: {ex.Message}";
    }

    if (dbOk)
    {
        JobEngine jobEngine = scope.ServiceProvider.GetRequiredService<JobEngine>();
        _ = await jobEngine.RecoverAfterRestartAsync();
    }

    serviceState.SetStorageHealth(dbStatus, vaultStatus);
}

app.MapGet("/health", (LocalServiceState state, ServiceDiagnosticsProvider diagnostics) =>
    Results.Ok(diagnostics.BuildHealth(state.CurrentSettings, state.DatabaseStatus, state.VaultStatus)));

app.MapGet("/api/v1/system/info", (LocalServiceState state) =>
    Results.Ok(new SystemInfoResponse(
        Product: "PrintSetu",
        ServiceName: "PrintSetu.LocalService",
        Version: serviceVersion,
        Mode: "local-only",
        CloudEnabled: state.CurrentSettings.CloudEnabled)));

await app.RunAsync();

/// <summary>
/// Entry-point partial declaration for integration test hosting via WebApplicationFactory.
/// </summary>
public partial class Program;
