using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.Runtime.Versioning;
using Windows.Data.Pdf;
using Windows.Storage;
using Windows.Storage.Streams;

namespace PrintSetu.Printing.Windows;

/// <summary>
/// Concrete ADR 0009 raster print adapter using the built-in Windows 10/11 OS PDF renderer
/// (<see cref="PdfDocument"/>) and GDI <see cref="PrintDocument"/> so jobs print cleanly through
/// official vendor drivers (Canon, Epson, Kyocera, Brother, HP, Konica Minolta) with zero AGPL
/// dependencies and zero raw-PDF passthrough failures on ink-tank/GDI queues.
///
/// IMPORTANT:
/// - Uses <see cref="StandardPrintController"/> for headless Windows Service execution (Session 0).
/// - Returning <see cref="SpoolerDispatchStatus.AcceptedBySpooler"/> NEVER means physical completion.
/// - Any exception raised after BeginPrint returns <see cref="SpoolerDispatchStatus.UncertainAfterTimeout"/>
///   so PrintSetu never blindly double-prints an uncertain job.
/// </summary>
[SupportedOSPlatform("windows10.0.19041.0")]
public sealed class WindowsDataPdfRasterPrintAdapter : IDocumentRasterPrintAdapter
{
    private const double RenderDpi = 300.0;
    private const uint MaxRasterEdgePx = 4961; // ~A3 long edge at 300 DPI — prevents decompression/RAM exhaustion.
    private const double MmPerInch = 25.4;
    private const double DipsPerInch = 96.0;

    public async Task<SpoolerDispatchResult> PrintRasterizedAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        VendorPrinterProfile profile,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(targetPrinter);
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(profile);
        cancellationToken.ThrowIfCancellationRequested();

        if (!File.Exists(request.DocumentPath))
        {
            return SpoolerDispatchResult.FailedBeforeDispatch("Document file is missing from managed vault.");
        }

        string contentType = (request.ContentType ?? string.Empty).Trim().ToLowerInvariant();
        if (contentType == "application/pdf")
        {
            return await PrintPdfAsync(targetPrinter, request, profile, cancellationToken).ConfigureAwait(false);
        }

        if (contentType is "image/png" or "image/jpeg" or "image/jpg")
        {
            return PrintSingleImage(targetPrinter, request, profile, cancellationToken);
        }

        return SpoolerDispatchResult.FailedBeforeDispatch(
            $"Unsupported content type '{request.ContentType}' for rasterized printing.");
    }

    private static async Task<SpoolerDispatchResult> PrintPdfAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        VendorPrinterProfile profile,
        CancellationToken cancellationToken)
    {
        PdfDocument pdf;
        try
        {
            StorageFile storageFile = await StorageFile.GetFileFromPathAsync(Path.GetFullPath(request.DocumentPath));
            pdf = await PdfDocument.LoadFromFileAsync(storageFile);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch(
                $"Windows.Data.Pdf failed to open document before dispatch: {ex.Message}");
        }

        if (pdf.PageCount == 0)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch("PDF document has no printable pages.");
        }

        PageRangeParseResult parsed = PageRangeParser.Parse(request.PageRange, (int)pdf.PageCount);
        if (!parsed.IsValid)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch(parsed.ErrorMessage ?? "Invalid page range.");
        }

        // Pre-render all selected pages to bounded 300 DPI bitmaps before starting the print job so
        // corrupt/unrenderable pages fail safely BEFORE anything touches the physical spooler.
        List<RenderedPage> pages = [];
        try
        {
            foreach (int oneBasedPage in parsed.Pages)
            {
                cancellationToken.ThrowIfCancellationRequested();
                uint zeroBasedIndex = (uint)(oneBasedPage - 1);
                using PdfPage page = pdf.GetPage(zeroBasedIndex);
                RenderedPage rendered = await RenderPdfPageAsync(page).ConfigureAwait(false);
                pages.Add(rendered);
            }

            return SendPagesToSpooler(targetPrinter, request, profile, pages);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch(
                $"PDF rasterization failed before spooler dispatch: {ex.Message}");
        }
        finally
        {
            foreach (RenderedPage p in pages)
            {
                p.Bitmap.Dispose();
            }
        }
    }

    private static async Task<RenderedPage> RenderPdfPageAsync(PdfPage page)
    {
        double widthMm = page.Size.Width * MmPerInch / DipsPerInch;
        double heightMm = page.Size.Height * MmPerInch / DipsPerInch;
        double pxWidth = page.Size.Width * RenderDpi / DipsPerInch;
        double pxHeight = page.Size.Height * RenderDpi / DipsPerInch;

        double clampScale = Math.Min(1.0, Math.Min(MaxRasterEdgePx / Math.Max(1.0, pxWidth), MaxRasterEdgePx / Math.Max(1.0, pxHeight)));
        uint destWidth = (uint)Math.Max(1, Math.Round(pxWidth * clampScale));

        PdfPageRenderOptions options = new()
        {
            DestinationWidth = destWidth,
            BackgroundColor = global::Windows.UI.Color.FromArgb(255, 255, 255, 255),
        };

        using InMemoryRandomAccessStream winRtStream = new();
        await page.RenderToStreamAsync(winRtStream, options);
        winRtStream.Seek(0);

        using Stream managedStream = winRtStream.AsStreamForRead();
        using MemoryStream copy = new();
        await managedStream.CopyToAsync(copy).ConfigureAwait(false);
        copy.Position = 0;

        using Image decoded = Image.FromStream(copy, useEmbeddedColorManagement: true, validateImageData: true);
        Bitmap owned = new(decoded);
        return new RenderedPage(owned, widthMm, heightMm);
    }

    private static SpoolerDispatchResult PrintSingleImage(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        VendorPrinterProfile profile,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        RenderedPage? singlePage = null;
        try
        {
            using Image decoded = Image.FromFile(Path.GetFullPath(request.DocumentPath), useEmbeddedColorManagement: true);
            if (decoded.Width <= 0 || decoded.Height <= 0)
            {
                return SpoolerDispatchResult.FailedBeforeDispatch("Image dimensions are invalid.");
            }

            double dpiX = decoded.HorizontalResolution > 0 ? decoded.HorizontalResolution : DipsPerInch;
            double dpiY = decoded.VerticalResolution > 0 ? decoded.VerticalResolution : DipsPerInch;
            double widthMm = decoded.Width * MmPerInch / dpiX;
            double heightMm = decoded.Height * MmPerInch / dpiY;
            singlePage = new RenderedPage(new Bitmap(decoded), widthMm, heightMm);

            return SendPagesToSpooler(targetPrinter, request, profile, [singlePage]);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch(
                $"Failed to decode image before spooler dispatch: {ex.Message}");
        }
        finally
        {
            singlePage?.Bitmap.Dispose();
        }
    }

    private static SpoolerDispatchResult SendPagesToSpooler(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        VendorPrinterProfile profile,
        IReadOnlyList<RenderedPage> pages)
    {
        if (pages.Count == 0)
        {
            return SpoolerDispatchResult.FailedBeforeDispatch("No pages were rendered for dispatch.");
        }

        if (request.Copies is < 1 or > PrinterCapabilityMatcher.MaxCopiesPerJob)
        {
            return SpoolerDispatchResult.Rejected($"Copy count {request.Copies} must be between 1 and {PrinterCapabilityMatcher.MaxCopiesPerJob}.");
        }

        using PrintDocument doc = new();
        doc.DocumentName = string.IsNullOrWhiteSpace(request.DocumentName) ? $"PrintSetu-{request.JobId}" : request.DocumentName;
        doc.PrintController = new StandardPrintController();

        PrinterSettings printerSettings = doc.PrinterSettings;
        printerSettings.PrinterName = targetPrinter.SystemName;
        if (!printerSettings.IsValid)
        {
            return SpoolerDispatchResult.Unavailable(
                $"Windows printer settings are invalid or printer '{targetPrinter.DisplayName}' is unreachable.");
        }

        printerSettings.Copies = (short)Math.Min(request.Copies, short.MaxValue);
        printerSettings.Duplex = ResolveDuplex(request.DuplexMode);

        doc.DefaultPageSettings.Color = string.Equals(request.ColorMode, "colour", StringComparison.OrdinalIgnoreCase);
        doc.DefaultPageSettings.Landscape = string.Equals(request.Orientation, "landscape", StringComparison.OrdinalIgnoreCase);

        PaperSize? matchedPaper = FindMatchingPaperSize(printerSettings, request.PaperSize);
        if (matchedPaper is not null)
        {
            doc.DefaultPageSettings.PaperSize = matchedPaper;
        }

        int pageIndex = 0;
        bool dispatchStarted = false;

        doc.BeginPrint += (_, _) =>
        {
            dispatchStarted = true;
            pageIndex = 0;
        };

        doc.PrintPage += (_, e) =>
        {
            RenderedPage current = pages[pageIndex];
            if (e.Graphics is not null)
            {
                e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                e.Graphics.SmoothingMode = SmoothingMode.HighQuality;
                e.Graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                e.Graphics.Clear(Color.White);

                double targetWidthMm = e.PageBounds.Width * MmPerInch / 100.0;
                double targetHeightMm = e.PageBounds.Height * MmPerInch / 100.0;

                PagePlacementMm placement = PageScaleCalculator.Calculate(
                    current.WidthMm,
                    current.HeightMm,
                    targetWidthMm,
                    targetHeightMm,
                    request.ScalingMode);

                float x = MmToHundredthsInch(placement.DrawXMm);
                float y = MmToHundredthsInch(placement.DrawYMm);
                float w = MmToHundredthsInch(placement.DrawWidthMm);
                float h = MmToHundredthsInch(placement.DrawHeightMm);

                e.Graphics.DrawImage(current.Bitmap, x, y, w, h);
            }

            pageIndex++;
            e.HasMorePages = pageIndex < pages.Count;
        };

        try
        {
            doc.Print();
            return SpoolerDispatchResult.Accepted(
                spoolerJobId: 0,
                $"Submitted {pages.Count} rasterized page(s) via Windows.Data.Pdf/GDI to {profile.VendorDisplayName} driver '{targetPrinter.DriverName}'. Awaiting physical completion confirmation.");
        }
        catch (Exception ex)
        {
            return dispatchStarted
                ? SpoolerDispatchResult.Uncertain(
                    spoolerJobId: null,
                    $"Print error after BeginPrint on '{targetPrinter.DisplayName}' ({ex.Message}). Do not auto-retry; inspect output tray.")
                : SpoolerDispatchResult.FailedBeforeDispatch(
                    $"Failed to start print job on '{targetPrinter.DisplayName}': {ex.Message}");
        }
    }

    private static Duplex ResolveDuplex(string? duplexMode)
    {
        if (string.IsNullOrWhiteSpace(duplexMode))
        {
            return Duplex.Simplex;
        }

        string mode = duplexMode.Trim().ToLowerInvariant();
        if (mode.Contains("short", StringComparison.Ordinal))
        {
            return Duplex.Horizontal;
        }

        if (mode.StartsWith("duplex", StringComparison.Ordinal))
        {
            return Duplex.Vertical;
        }

        return Duplex.Simplex;
    }

    private static PaperSize? FindMatchingPaperSize(PrinterSettings settings, string requestedPaperSize)
    {
        if (string.IsNullOrWhiteSpace(requestedPaperSize))
        {
            return null;
        }

        string canonical = VendorPrinterProfileResolver.NormalizePaperSize(requestedPaperSize);
        foreach (PaperSize candidate in settings.PaperSizes)
        {
            if (string.Equals(VendorPrinterProfileResolver.NormalizePaperSize(candidate.PaperName), canonical, StringComparison.OrdinalIgnoreCase))
            {
                return candidate;
            }
        }

        return null;
    }

    private static float MmToHundredthsInch(double mm) => (float)(mm / MmPerInch * 100.0);

    private sealed record RenderedPage(Bitmap Bitmap, double WidthMm, double HeightMm);
}
