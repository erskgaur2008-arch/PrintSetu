using System.Net;
using System.Reflection;
using PrintSetu.Contracts;
using PrintSetu.Core;
using PrintSetu.LocalService;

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

LocalServiceState serviceState = new(settingsStore, settings, startupWarnings);
ServiceDiagnosticsProvider diagnosticsProvider = new(serviceVersion);

builder.Services.AddSingleton(settingsStore);
builder.Services.AddSingleton(serviceState);
builder.Services.AddSingleton(diagnosticsProvider);
builder.Services.AddSingleton<IpcCommandDispatcher>();

if (!disablePipe)
{
    builder.Services.AddHostedService<IpcNamedPipeHostedService>();
}

// Enforce loopback-only Kestrel binding in Phase 2 unless running inside TestServer.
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

app.MapGet("/health", (LocalServiceState state, ServiceDiagnosticsProvider diagnostics) =>
    Results.Ok(diagnostics.BuildHealth(state.CurrentSettings)));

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
