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
    public const string WindowsRasterAssemblyName = "PrintSetu.Printing.Windows.dll";
    public const string WindowsRasterAdapterTypeName = "PrintSetu.Printing.Windows.WindowsDataPdfRasterPrintAdapter";

    public static IPrintProvider CreateDefault()
    {
        if (!OperatingSystem.IsWindows())
        {
            return new UnsupportedPlatformPrintProvider();
        }

        IDocumentRasterPrintAdapter? rasterAdapter = TryLoadRasterAdapterFromDirectory(AppContext.BaseDirectory);
        return new WindowsSpoolerPrintProvider(rasterAdapter, allowRawPdfDirect: false);
    }

    public static IDocumentRasterPrintAdapter? TryLoadRasterAdapterFromDirectory(string directory)
    {
        if (string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
        {
            return null;
        }

        string candidatePath = Path.Combine(directory, WindowsRasterAssemblyName);
        if (!File.Exists(candidatePath))
        {
            return null;
        }

        try
        {
            System.Reflection.Assembly assembly = System.Reflection.Assembly.LoadFrom(candidatePath);
            Type? type = assembly.GetType(WindowsRasterAdapterTypeName, throwOnError: false);
            if (type is null || !typeof(IDocumentRasterPrintAdapter).IsAssignableFrom(type))
            {
                return null;
            }

            return Activator.CreateInstance(type) as IDocumentRasterPrintAdapter;
        }
        catch (Exception ex) when (ex is IOException or BadImageFormatException or TypeLoadException or System.Reflection.TargetInvocationException or MissingMethodException)
        {
            return null;
        }
    }
}
