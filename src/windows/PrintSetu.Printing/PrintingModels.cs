namespace PrintSetu.Printing;

public enum PrinterAvailability
{
    Unknown = 0,
    Online = 1,
    Offline = 2,
    Paused = 3,
    Error = 4,
}

public sealed record PrinterInfo(
    string SystemName,
    string DisplayName,
    string DriverName,
    string PortName,
    bool IsColourCapable,
    bool SupportsDuplex,
    IReadOnlyList<string> SupportedPaperSizes,
    PrinterAvailability Availability,
    string StatusText,
    string ConsumablesStatus,
    int QueueLength,
    bool IsDefault);

public sealed record PrintJobRequest(
    string JobId,
    string DocumentPath,
    string ContentType,
    string ColorMode,
    string PaperSize,
    string Orientation,
    string DuplexMode,
    string ScalingMode,
    int Copies,
    string PageRange,
    string DocumentName);

public enum SpoolerDispatchStatus
{
    AcceptedBySpooler = 0,
    RejectedIncompatible = 1,
    PrinterUnavailable = 2,
    FailedBeforeDispatch = 3,
    UncertainAfterTimeout = 4,
}

/// <summary>
/// Result of attempting to hand a validated print job to a printer spooler.
/// Note: AcceptedBySpooler NEVER means physical printing is completed.
/// </summary>
public sealed record SpoolerDispatchResult(
    SpoolerDispatchStatus Status,
    int? SpoolerJobId,
    string Message,
    bool IsSafeToAutoRetry)
{
    public static SpoolerDispatchResult Accepted(int spoolerJobId, string message) =>
        new(SpoolerDispatchStatus.AcceptedBySpooler, spoolerJobId, message, IsSafeToAutoRetry: false);

    public static SpoolerDispatchResult Uncertain(int? spoolerJobId, string message) =>
        new(SpoolerDispatchStatus.UncertainAfterTimeout, spoolerJobId, message, IsSafeToAutoRetry: false);

    public static SpoolerDispatchResult Rejected(string message) =>
        new(SpoolerDispatchStatus.RejectedIncompatible, null, message, IsSafeToAutoRetry: false);

    public static SpoolerDispatchResult Unavailable(string message) =>
        new(SpoolerDispatchStatus.PrinterUnavailable, null, message, IsSafeToAutoRetry: true);

    public static SpoolerDispatchResult FailedBeforeDispatch(string message) =>
        new(SpoolerDispatchStatus.FailedBeforeDispatch, null, message, IsSafeToAutoRetry: false);
}

public interface IPrintProvider
{
    Task<IReadOnlyList<PrinterInfo>> DiscoverPrintersAsync(CancellationToken cancellationToken = default);

    Task<PrinterInfo?> GetPrinterStatusAsync(string systemPrinterName, CancellationToken cancellationToken = default);

    Task<SpoolerDispatchResult> SubmitJobAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        CancellationToken cancellationToken = default);

    Task<SpoolerDispatchResult> PrintTestPageAsync(
        PrinterInfo targetPrinter,
        string shopName,
        CancellationToken cancellationToken = default);

    Task<bool> TryCancelSpoolerJobAsync(
        string systemPrinterName,
        int spoolerJobId,
        CancellationToken cancellationToken = default);
}
