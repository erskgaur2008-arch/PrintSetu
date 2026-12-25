namespace PrintSetu.Printing;

/// <summary>
/// Explicitly reports unsupported platform printing rather than silently simulating physical prints.
/// </summary>
public sealed class UnsupportedPlatformPrintProvider : IPrintProvider
{
    public Task<IReadOnlyList<PrinterInfo>> DiscoverPrintersAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult<IReadOnlyList<PrinterInfo>>([]);

    public Task<PrinterInfo?> GetPrinterStatusAsync(string systemPrinterName, CancellationToken cancellationToken = default) =>
        Task.FromResult<PrinterInfo?>(null);

    public Task<SpoolerDispatchResult> SubmitJobAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(SpoolerDispatchResult.FailedBeforeDispatch(
            "Windows Print Spooler is not available on this operating system."));

    public Task<SpoolerDispatchResult> PrintTestPageAsync(
        PrinterInfo targetPrinter,
        string shopName,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(SpoolerDispatchResult.FailedBeforeDispatch(
            "Windows Print Spooler is not available on this operating system."));

    public Task<bool> TryCancelSpoolerJobAsync(
        string systemPrinterName,
        int spoolerJobId,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(false);
}

public static class PrintProviderFactory
{
    public static IPrintProvider CreateDefault() =>
        OperatingSystem.IsWindows()
            ? new WindowsSpoolerPrintProvider()
            : new UnsupportedPlatformPrintProvider();
}
