using System.Net;
using System.Reflection;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.Data;
using PrintSetu.Data.Audit;
using PrintSetu.Data.Backup;
using PrintSetu.Data.Jobs;
using PrintSetu.Data.Storage;
using PrintSetu.LocalService;
using PrintSetu.LocalService.Endpoints;
using PrintSetu.LocalService.Security;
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

using ShopLicenseStore licenseStore = new(settingsStore.DataDirectory);
_ = await licenseStore.LoadAndGetSnapshotAsync();

using PcSyncStore pcSyncStore = new(settingsStore.DataDirectory);
_ = await pcSyncStore.LoadAsync();

PrintSetu.LocalService.Remote.RelayConfigStore relayConfigStore = new(settingsStore.DataDirectory);
_ = await relayConfigStore.LoadAsync();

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

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton(settingsStore);
builder.Services.AddSingleton(licenseStore);
builder.Services.AddSingleton(pcSyncStore);
builder.Services.AddSingleton(serviceState);
builder.Services.AddSingleton(diagnosticsProvider);
builder.Services.AddSingleton(documentVault);
builder.Services.AddSingleton<PairingAndTokenService>();
builder.Services.AddSingleton<ShopProfileSignatureService>();
builder.Services.AddHttpClient<PrintSetu.LocalService.Cloud.CloudLicenseStatusClient>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
});
builder.Services.AddHttpClient<PrintSetu.LocalService.Cloud.CloudDashboardSyncClient>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(12);
});
builder.Services.AddHostedService<PrintSetu.LocalService.Cloud.CloudDashboardSyncHostedService>();
builder.Services.AddSingleton(relayConfigStore);
builder.Services.AddSingleton(new PrintSetu.LocalService.Remote.RemoteInboxStore(relayConfigStore.InboxDirectory));
builder.Services.AddHttpClient<PrintSetu.LocalService.Remote.HttpRemoteRelayClient>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddSingleton<PrintSetu.LocalService.Remote.IRemoteRelayClient>(sp =>
    sp.GetRequiredService<PrintSetu.LocalService.Remote.HttpRemoteRelayClient>());
builder.Services.AddHostedService(sp => new PrintSetu.LocalService.Remote.RemoteRelayHostedService(
    sp.GetRequiredService<PrintSetu.LocalService.Remote.RelayConfigStore>(),
    (PrintSetu.LocalService.Remote.HttpRemoteRelayClient)sp.GetRequiredService<PrintSetu.LocalService.Remote.IRemoteRelayClient>()));
builder.Services.AddSingleton<PrintSetu.LocalService.Cloud.ICloudSyncAdapter, PrintSetu.LocalService.Cloud.DisabledCloudSyncAdapter>();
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
builder.Services.AddScoped<PrintSetu.Data.Operations.BillingService>();
builder.Services.AddScoped<PrintSetu.Data.Operations.LoyaltyService>();
builder.Services.AddScoped<PrintSetu.Data.Operations.ReportsService>();
builder.Services.AddSingleton<IpcCommandDispatcher>();

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy(PrintSetuApiEndpoints.PairingRatePolicy, httpContext =>
        RateLimitPartition.GetFixedWindowLimiter(
            httpContext.Connection.RemoteIpAddress?.ToString() ?? "local",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 10,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            }));

    options.AddPolicy(PrintSetuApiEndpoints.PublicWriteRatePolicy, httpContext =>
        RateLimitPartition.GetFixedWindowLimiter(
            httpContext.Connection.RemoteIpAddress?.ToString() ?? "local",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 60,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            }));
});

if (!disablePipe)
{
    builder.Services.AddHostedService<IpcNamedPipeHostedService>();
}

// Enforce loopback-only Kestrel binding by default until LAN TLS certificate onboarding (ADR 0004).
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

// Baseline security headers on all HTTP responses.
app.Use(async (context, next) =>
{
    context.Response.Headers.XContentTypeOptions = "nosniff";
    context.Response.Headers.XFrameOptions = "DENY";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    context.Response.Headers.CacheControl = "no-store";
    await next();
});

app.UseRateLimiter();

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

app.MapGet("/api/v1/system/license", (ShopLicenseStore store) =>
    Results.Ok(store.GetSnapshot()));

app.MapGet("/api/v1/system/sync-status", (PcSyncStore syncStore) =>
    Results.Ok(syncStore.GetStatusSnapshot()));

app.MapPrintSetuApiV1();
app.MapPrintSetuOperationsV1();

// Optionally serve the static QR customer page bundle from an explicit configured folder
// or the sibling MSI Web\customer folder (never vault/DB).
string? customerWebRoot = builder.Configuration["PrintSetu:CustomerWebRoot"];
if (string.IsNullOrWhiteSpace(customerWebRoot))
{
    string msiCustomerCandidate = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "Web", "customer"));
    if (Directory.Exists(msiCustomerCandidate))
    {
        customerWebRoot = msiCustomerCandidate;
    }
}

if (!string.IsNullOrWhiteSpace(customerWebRoot) && Directory.Exists(customerWebRoot))
{
    string resolvedWebRoot = Path.GetFullPath(customerWebRoot);
    string resolvedVault = Path.GetFullPath(vaultPath);
    if (!resolvedWebRoot.StartsWith(resolvedVault, StringComparison.OrdinalIgnoreCase))
    {
        Microsoft.Extensions.FileProviders.PhysicalFileProvider fileProvider = new(resolvedWebRoot);
        app.UseDefaultFiles(new DefaultFilesOptions
        {
            FileProvider = fileProvider,
            RequestPath = string.Empty,
        });
        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = fileProvider,
            RequestPath = string.Empty,
            ServeUnknownFileTypes = false,
        });
    }
}

string? shopSiteRoot = builder.Configuration["PrintSetu:ShopSiteRoot"];
if (string.IsNullOrWhiteSpace(shopSiteRoot))
{
    string msiSiteCandidate = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "Web", "site"));
    if (Directory.Exists(msiSiteCandidate))
    {
        shopSiteRoot = msiSiteCandidate;
    }
}

if (!string.IsNullOrWhiteSpace(shopSiteRoot) && Directory.Exists(shopSiteRoot))
{
    string resolvedSiteRoot = Path.GetFullPath(shopSiteRoot);
    string resolvedVault = Path.GetFullPath(vaultPath);
    if (!resolvedSiteRoot.StartsWith(resolvedVault, StringComparison.OrdinalIgnoreCase))
    {
        Microsoft.Extensions.FileProviders.PhysicalFileProvider siteProvider = new(resolvedSiteRoot);
        app.UseDefaultFiles(new DefaultFilesOptions
        {
            FileProvider = siteProvider,
            RequestPath = "/site",
        });
        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = siteProvider,
            RequestPath = "/site",
            ServeUnknownFileTypes = false,
        });
    }
}

await app.RunAsync();

/// <summary>
/// Entry-point partial declaration for integration test hosting via WebApplicationFactory.
/// </summary>
public partial class Program;
