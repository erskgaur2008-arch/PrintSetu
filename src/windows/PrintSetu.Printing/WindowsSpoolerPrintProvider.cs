using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace PrintSetu.Printing;

/// <summary>
/// Windows Print Spooler integration using winspool.drv P/Invoke.
/// IMPORTANT:
/// - Physical output cannot be claimed solely from AcceptedBySpooler.
/// - Consumables report "unavailable" unless reliably exposed by device/driver.
/// - RAW writes work directly for PCL/PS/PDF-direct printers and test PDFs where supported;
///   final GDI/XPS PDF rasterizer selection (Windows.Data.Pdf vs PDFium) is recorded in ADR 0009
///   during physical printer testing on Windows.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class WindowsSpoolerPrintProvider : IPrintProvider
{
    private const uint PrinterEnumLocal = 0x00000002;
    private const uint PrinterEnumConnections = 0x00000004;

    private const uint PrinterStatusPaused = 0x00000001;
    private const uint PrinterStatusError = 0x00000002;
    private const uint PrinterStatusPendingDeletion = 0x00000004;
    private const uint PrinterStatusPaperJam = 0x00000008;
    private const uint PrinterStatusPaperOut = 0x00000010;
    private const uint PrinterStatusOffline = 0x00000080;
    private const uint PrinterStatusDoorOpen = 0x00400000;

    private const ushort DcDuplex = 7;
    private const ushort DcPaperNames = 16;
    private const ushort DcColorDevice = 32;
    private const int PaperNameChars = 64;
    private const uint JobControlCancel = 3;

    private readonly IDocumentRasterPrintAdapter? _rasterAdapter;
    private readonly bool _allowRawPdfDirect;

    public WindowsSpoolerPrintProvider(
        IDocumentRasterPrintAdapter? rasterAdapter = null,
        bool allowRawPdfDirect = false)
    {
        _rasterAdapter = rasterAdapter;
        _allowRawPdfDirect = allowRawPdfDirect;
    }

    public Task<IReadOnlyList<PrinterInfo>> DiscoverPrintersAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        List<PrinterInfo> printers = EnumeratePrintersInternal();
        return Task.FromResult<IReadOnlyList<PrinterInfo>>(printers);
    }

    public async Task<PrinterInfo?> GetPrinterStatusAsync(string systemPrinterName, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(systemPrinterName);
        IReadOnlyList<PrinterInfo> all = await DiscoverPrintersAsync(cancellationToken).ConfigureAwait(false);
        return all.FirstOrDefault(p => string.Equals(p.SystemName, systemPrinterName, StringComparison.OrdinalIgnoreCase));
    }

    public async Task<SpoolerDispatchResult> SubmitJobAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(targetPrinter);
        ArgumentNullException.ThrowIfNull(request);
        cancellationToken.ThrowIfCancellationRequested();

        CapabilityCheckResult check = PrinterCapabilityMatcher.Evaluate(targetPrinter, request);
        if (!check.IsCompatible)
        {
            return SpoolerDispatchResult.Rejected(string.Join("; ", check.Reasons));
        }

        if (!File.Exists(request.DocumentPath))
        {
            return SpoolerDispatchResult.FailedBeforeDispatch("Document file is missing from managed vault.");
        }

        VendorPrinterProfile profile = VendorPrinterProfileResolver.Resolve(
            targetPrinter.DisplayName, targetPrinter.DriverName, targetPrinter.PortName);

        if (_rasterAdapter is not null)
        {
            return await _rasterAdapter.PrintRasterizedAsync(targetPrinter, request, profile, cancellationToken)
                .ConfigureAwait(false);
        }

        if (VendorPrinterProfileResolver.CanUseRawPdfDirect(profile, _allowRawPdfDirect) &&
            string.Equals(request.ContentType, "application/pdf", StringComparison.OrdinalIgnoreCase))
        {
            byte[] payload = await File.ReadAllBytesAsync(request.DocumentPath, cancellationToken).ConfigureAwait(false);
            return SendRawDocument(targetPrinter.SystemName, request.DocumentName, "RAW", payload);
        }

        return SpoolerDispatchResult.FailedBeforeDispatch(
            $"Printer '{targetPrinter.DisplayName}' ({profile.VendorDisplayName} / {profile.DriverFamily}) requires rasterized driver dispatch (ADR 0009). Configure a Windows.Data.Pdf raster adapter before printing.");
    }

    public async Task<SpoolerDispatchResult> PrintTestPageAsync(
        PrinterInfo targetPrinter,
        string shopName,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(targetPrinter);
        cancellationToken.ThrowIfCancellationRequested();

        if (targetPrinter.Availability != PrinterAvailability.Online)
        {
            return SpoolerDispatchResult.Unavailable(
                $"Printer '{targetPrinter.DisplayName}' is not online ({targetPrinter.Availability}).");
        }

        VendorPrinterProfile profile = VendorPrinterProfileResolver.Resolve(
            targetPrinter.DisplayName, targetPrinter.DriverName, targetPrinter.PortName);

        if (_rasterAdapter is not null)
        {
            string tempPdf = Path.Combine(Path.GetTempPath(), $"printsetu-test-{Guid.NewGuid():N}.pdf");
            try
            {
                byte[] pdfBytes = TestPageGenerator.CreateTestPagePdf(shopName, targetPrinter.DisplayName, DateTimeOffset.UtcNow);
                await File.WriteAllBytesAsync(tempPdf, pdfBytes, cancellationToken).ConfigureAwait(false);
                PrintJobRequest req = new(
                    JobId: $"test-{Guid.NewGuid():N}",
                    DocumentPath: tempPdf,
                    ContentType: "application/pdf",
                    ColorMode: targetPrinter.IsColourCapable ? "colour" : "bw",
                    PaperSize: "A4",
                    Orientation: "portrait",
                    DuplexMode: "simplex",
                    ScalingMode: "fit",
                    Copies: 1,
                    PageRange: "all",
                    DocumentName: "PrintSetu Test Page");
                return await _rasterAdapter.PrintRasterizedAsync(targetPrinter, req, profile, cancellationToken)
                    .ConfigureAwait(false);
            }
            finally
            {
                if (File.Exists(tempPdf))
                {
                    File.Delete(tempPdf);
                }
            }
        }

        if (VendorPrinterProfileResolver.CanUseRawPdfDirect(profile, _allowRawPdfDirect))
        {
            byte[] pdf = TestPageGenerator.CreateTestPagePdf(shopName, targetPrinter.DisplayName, DateTimeOffset.UtcNow);
            return SendRawDocument(targetPrinter.SystemName, "PrintSetu Test Page", "RAW", pdf);
        }

        return SpoolerDispatchResult.FailedBeforeDispatch(
            $"Test page blocked for '{targetPrinter.DisplayName}' ({profile.VendorDisplayName} / {profile.DriverFamily}): raw PDF passthrough is disabled unless explicitly verified (ADR 0009).");
    }

    public Task<bool> TryCancelSpoolerJobAsync(
        string systemPrinterName,
        int spoolerJobId,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(systemPrinterName);
        cancellationToken.ThrowIfCancellationRequested();

        if (!OpenPrinterW(systemPrinterName, out nint handle, nint.Zero))
        {
            return Task.FromResult(false);
        }

        try
        {
            return Task.FromResult(SetJobW(handle, spoolerJobId, 0, nint.Zero, JobControlCancel));
        }
        finally
        {
            ClosePrinter(handle);
        }
    }

    private static List<PrinterInfo> EnumeratePrintersInternal()
    {
        uint flags = PrinterEnumLocal | PrinterEnumConnections;
        _ = EnumPrintersW(flags, null, 2, nint.Zero, 0, out uint needed, out _);
        if (needed == 0)
        {
            return [];
        }

        string? defaultPrinter = GetDefaultPrinterName();
        nint buffer = Marshal.AllocHGlobal((int)needed);
        try
        {
            if (!EnumPrintersW(flags, null, 2, buffer, needed, out _, out uint returned))
            {
                return [];
            }

            List<PrinterInfo> results = new((int)returned);
            int structSize = Marshal.SizeOf<PrinterInfo2W>();
            for (int i = 0; i < returned; i++)
            {
                nint entryPtr = buffer + (i * structSize);
                PrinterInfo2W raw = Marshal.PtrToStructure<PrinterInfo2W>(entryPtr);
                if (string.IsNullOrWhiteSpace(raw.PrinterName))
                {
                    continue;
                }

                string portName = raw.PortName ?? string.Empty;
                string driverName = raw.DriverName ?? string.Empty;
                if (VirtualPrinterFilter.IsVirtualPrinter(raw.PrinterName, driverName, portName))
                {
                    continue;
                }

                (PrinterAvailability availability, string statusText) = MapStatus(raw.Status);
                bool isColour = QueryBooleanCapability(raw.PrinterName, portName, DcColorDevice);
                bool supportsDuplex = QueryBooleanCapability(raw.PrinterName, portName, DcDuplex);
                IReadOnlyList<string> papers = QueryPaperSizes(raw.PrinterName, portName);
                bool isDefault = !string.IsNullOrWhiteSpace(defaultPrinter) &&
                    string.Equals(raw.PrinterName, defaultPrinter, StringComparison.OrdinalIgnoreCase);

                results.Add(new PrinterInfo(
                    SystemName: raw.PrinterName,
                    DisplayName: raw.PrinterName,
                    DriverName: raw.DriverName ?? string.Empty,
                    PortName: portName,
                    IsColourCapable: isColour,
                    SupportsDuplex: supportsDuplex,
                    SupportedPaperSizes: papers,
                    Availability: availability,
                    StatusText: statusText,
                    ConsumablesStatus: "unavailable",
                    QueueLength: (int)raw.Jobs,
                    IsDefault: isDefault));
            }

            return results;
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static string? GetDefaultPrinterName()
    {
        uint size = 0;
        _ = GetDefaultPrinterW(null, ref size);
        if (size == 0)
        {
            return null;
        }

        char[] buffer = new char[size];
        return GetDefaultPrinterW(buffer, ref size)
            ? new string(buffer).TrimEnd('\0')
            : null;
    }

    private static SpoolerDispatchResult SendRawDocument(string printerName, string docName, string dataType, byte[] data)
    {
        if (!OpenPrinterW(printerName, out nint printerHandle, nint.Zero))
        {
            return SpoolerDispatchResult.Unavailable($"OpenPrinter failed for '{printerName}' (Win32 error {Marshal.GetLastWin32Error()}).");
        }

        bool docStarted = false;
        int spoolerJobId = 0;

        try
        {
            DocInfo1W docInfo = new()
            {
                DocName = docName,
                OutputFile = null,
                DataType = dataType,
            };

            spoolerJobId = StartDocPrinterW(printerHandle, 1, ref docInfo);
            if (spoolerJobId <= 0)
            {
                return SpoolerDispatchResult.FailedBeforeDispatch($"StartDocPrinter failed (Win32 error {Marshal.GetLastWin32Error()}).");
            }

            docStarted = true;

            if (!StartPagePrinter(printerHandle))
            {
                return SpoolerDispatchResult.Uncertain(spoolerJobId, $"StartPagePrinter failed after spooler job {spoolerJobId} was created (Win32 error {Marshal.GetLastWin32Error()}).");
            }

            try
            {
                int writtenTotal = 0;
                nint unmanaged = Marshal.AllocHGlobal(data.Length);
                try
                {
                    Marshal.Copy(data, 0, unmanaged, data.Length);
                    if (!WritePrinter(printerHandle, unmanaged, (uint)data.Length, out uint written))
                    {
                        return SpoolerDispatchResult.Uncertain(spoolerJobId, $"WritePrinter failed mid-dispatch (Win32 error {Marshal.GetLastWin32Error()}). Do not auto-retry.");
                    }

                    writtenTotal = (int)written;
                }
                finally
                {
                    Marshal.FreeHGlobal(unmanaged);
                }

                if (writtenTotal != data.Length)
                {
                    return SpoolerDispatchResult.Uncertain(spoolerJobId, $"Short write to spooler ({writtenTotal}/{data.Length} bytes). Operator verification required.");
                }
            }
            finally
            {
                _ = EndPagePrinter(printerHandle);
            }

            if (!EndDocPrinter(printerHandle))
            {
                return SpoolerDispatchResult.Uncertain(spoolerJobId, $"EndDocPrinter failed for spooler job {spoolerJobId}. Verify printer output before retrying.");
            }

            docStarted = false;
            return SpoolerDispatchResult.Accepted(spoolerJobId, "Submitted to Windows Print Spooler; awaiting physical completion confirmation.");
        }
        finally
        {
            if (docStarted)
            {
                _ = EndDocPrinter(printerHandle);
            }

            _ = ClosePrinter(printerHandle);
        }
    }

    private static (PrinterAvailability Availability, string StatusText) MapStatus(uint status)
    {
        if (status == 0)
        {
            return (PrinterAvailability.Online, "Ready");
        }

        if ((status & PrinterStatusPaperJam) != 0)
        {
            return (PrinterAvailability.Error, "Paper jam");
        }

        if ((status & PrinterStatusPaperOut) != 0)
        {
            return (PrinterAvailability.Error, "Out of paper");
        }

        if ((status & PrinterStatusDoorOpen) != 0)
        {
            return (PrinterAvailability.Error, "Door open");
        }

        if ((status & PrinterStatusError) != 0 || (status & PrinterStatusPendingDeletion) != 0)
        {
            return (PrinterAvailability.Error, "Printer error");
        }

        if ((status & PrinterStatusOffline) != 0)
        {
            return (PrinterAvailability.Offline, "Offline");
        }

        if ((status & PrinterStatusPaused) != 0)
        {
            return (PrinterAvailability.Paused, "Paused");
        }

        return (PrinterAvailability.Online, "Busy / active");
    }

    private static bool QueryBooleanCapability(string printerName, string portName, ushort capability)
    {
        int result = DeviceCapabilitiesW(printerName, portName, capability, nint.Zero, nint.Zero);
        return result > 0;
    }

    private static IReadOnlyList<string> QueryPaperSizes(string printerName, string portName)
    {
        int count = DeviceCapabilitiesW(printerName, portName, DcPaperNames, nint.Zero, nint.Zero);
        if (count <= 0)
        {
            return ["A4"];
        }

        int bufferBytes = count * PaperNameChars * sizeof(char);
        nint buffer = Marshal.AllocHGlobal(bufferBytes);
        try
        {
            int copied = DeviceCapabilitiesW(printerName, portName, DcPaperNames, buffer, nint.Zero);
            if (copied <= 0)
            {
                return ["A4"];
            }

            HashSet<string> sizes = new(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < copied; i++)
            {
                string name = Marshal.PtrToStringUni(buffer + (i * PaperNameChars * sizeof(char)), PaperNameChars)
                    .TrimEnd('\0')
                    .Trim();
                if (!string.IsNullOrEmpty(name))
                {
                    sizes.Add(name);
                }
            }

            return sizes.Count == 0 ? ["A4"] : [.. sizes];
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PrinterInfo2W
    {
        public string? ServerName;
        public string? PrinterName;
        public string? ShareName;
        public string? PortName;
        public string? DriverName;
        public string? Comment;
        public string? Location;
        public nint DevMode;
        public string? SepFile;
        public string? PrintProcessor;
        public string? DataType;
        public string? Parameters;
        public nint SecurityDescriptor;
        public uint Attributes;
        public uint Priority;
        public uint DefaultPriority;
        public uint StartTime;
        public uint UntilTime;
        public uint Status;
        public uint Jobs;
        public uint AveragePPM;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo1W
    {
        public string? DocName;
        public string? OutputFile;
        public string? DataType;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "EnumPrintersW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EnumPrintersW(
        uint flags,
        string? name,
        uint level,
        nint printerEnum,
        uint cbBuf,
        out uint pcbNeeded,
        out uint pcReturned);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenPrinterW(string printerName, out nint phPrinter, nint pDefault);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ClosePrinter(nint hPrinter);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int StartDocPrinterW(nint hPrinter, int level, ref DocInfo1W docInfo);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EndDocPrinter(nint hPrinter);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool StartPagePrinter(nint hPrinter);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EndPagePrinter(nint hPrinter);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool WritePrinter(nint hPrinter, nint pBytes, uint dwCount, out uint dwWritten);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "SetJobW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetJobW(nint hPrinter, int jobId, int level, nint pJob, uint command);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "DeviceCapabilitiesW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int DeviceCapabilitiesW(string pDevice, string pPort, ushort fwCapability, nint pOutput, nint pDevMode);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winspool.drv", EntryPoint = "GetDefaultPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetDefaultPrinterW(char[]? pszBuffer, ref uint pcchBuffer);
}
