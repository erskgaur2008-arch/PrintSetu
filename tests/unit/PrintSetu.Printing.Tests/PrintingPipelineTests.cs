using System.Buffers.Binary;
using System.Text;

namespace PrintSetu.Printing.Tests;

public sealed class PrintingPipelineTests
{
    [Theory]
    [InlineData(null, 5, new[] { 1, 2, 3, 4, 5 })]
    [InlineData("all", 3, new[] { 1, 2, 3 })]
    [InlineData("2", 5, new[] { 2 })]
    [InlineData("1, 3, 5", 5, new[] { 1, 3, 5 })]
    [InlineData("2-4, 3-5", 5, new[] { 2, 3, 4, 5 })]
    public void PageRangeParser_ParsesValidRangesDeterministically(string? range, int total, int[] expected)
    {
        PageRangeParseResult result = PageRangeParser.Parse(range, total);

        Assert.True(result.IsValid);
        Assert.Equal(expected, result.Pages);
        Assert.Equal(expected.Length, result.SelectedPageCount);
    }

    [Theory]
    [InlineData("0", 5)]
    [InlineData("6", 5)]
    [InlineData("4-2", 5)]
    [InlineData("1,,3", 5)]
    [InlineData("1-a", 5)]
    [InlineData("-1", 5)]
    [InlineData("1", 0)]
    public void PageRangeParser_RejectsInvalidRanges(string range, int total)
    {
        PageRangeParseResult result = PageRangeParser.Parse(range, total);

        Assert.False(result.IsValid);
        Assert.NotEmpty(result.ErrorMessage!);
    }

    [Fact]
    public void TestPageGenerator_ProducesValidA4PdfInspectableByPdfPig()
    {
        byte[] pdfBytes = TestPageGenerator.CreateTestPagePdf(
            "Sharma Prints (Main)",
            "HP LaserJet Pro",
            new DateTimeOffset(2026, 12, 25, 9, 30, 0, TimeSpan.Zero));

        using MemoryStream ms = new(pdfBytes);
        DocumentInspectionResult inspection = DocumentInspector.Inspect(ms, "application/pdf");

        Assert.True(inspection.IsValid);
        Assert.Equal(1, inspection.PageCount);
        Assert.Single(inspection.PageSizesMm);
        Assert.InRange(inspection.PageSizesMm[0].WidthMm, 209.0, 211.0); // A4 ~ 210 mm
        Assert.InRange(inspection.PageSizesMm[0].HeightMm, 296.0, 298.0); // A4 ~ 297 mm
    }

    [Fact]
    public void DocumentInspector_EnforcesMaxPageCapAndRejectsCorruptPdf()
    {
        byte[] multiPagePdf = BuildMinimalPdf(pageCount: 4);
        using MemoryStream okStream = new(multiPagePdf);
        DocumentInspectionResult ok = DocumentInspector.Inspect(okStream, "application/pdf", maxPages: 10);
        Assert.True(ok.IsValid);
        Assert.Equal(4, ok.PageCount);

        using MemoryStream cappedStream = new(multiPagePdf);
        DocumentInspectionResult capped = DocumentInspector.Inspect(cappedStream, "application/pdf", maxPages: 3);
        Assert.False(capped.IsValid);
        Assert.Equal("too_many_pages", capped.ErrorCode);

        using MemoryStream corruptStream = new(Encoding.ASCII.GetBytes("%PDF-1.4\nnot really a pdf"));
        DocumentInspectionResult corrupt = DocumentInspector.Inspect(corruptStream, "application/pdf");
        Assert.False(corrupt.IsValid);
        Assert.Equal("corrupt_pdf", corrupt.ErrorCode);
    }

    [Fact]
    public void DocumentInspector_InspectsPngAndJpegHeadersAndBlocksDecompressionBombs()
    {
        byte[] validPng = BuildMinimalPngHeader(1200, 1800);
        using MemoryStream pngStream = new(validPng);
        DocumentInspectionResult png = DocumentInspector.Inspect(pngStream, "image/png");
        Assert.True(png.IsValid);
        Assert.Equal(1, png.PageCount);
        Assert.Equal(1200, png.ImageWidthPx);
        Assert.Equal(1800, png.ImageHeightPx);

        byte[] bombPng = BuildMinimalPngHeader(50_000, 50_000);
        using MemoryStream bombStream = new(bombPng);
        DocumentInspectionResult bomb = DocumentInspector.Inspect(bombStream, "image/png", maxImageDimensionPx: 16_000);
        Assert.False(bomb.IsValid);
        Assert.Equal("image_dimensions_too_large", bomb.ErrorCode);

        byte[] validJpeg = BuildMinimalJpegHeader(2480, 3508);
        using MemoryStream jpgStream = new(validJpeg);
        DocumentInspectionResult jpg = DocumentInspector.Inspect(jpgStream, "image/jpeg");
        Assert.True(jpg.IsValid);
        Assert.Equal(2480, jpg.ImageWidthPx);
        Assert.Equal(3508, jpg.ImageHeightPx);
    }

    [Fact]
    public void CapabilityMatcher_RejectsIncompatibleSettingsAndLoadBalancesSafely()
    {
        PrinterInfo bwPrinter = new(
            "HP-BW", "HP B&W", "PCL6", "USB001",
            IsColourCapable: false, SupportsDuplex: true,
            SupportedPaperSizes: ["A4", "A5"],
            PrinterAvailability.Online, "Ready", "unavailable", QueueLength: 0, IsDefault: true);

        PrinterInfo colourBusy = new(
            "EPSON-C1", "Epson Colour 1", "ESC/P", "USB002",
            IsColourCapable: true, SupportsDuplex: false,
            SupportedPaperSizes: ["A4", "A3"],
            PrinterAvailability.Online, "Ready", "unavailable", QueueLength: 5, IsDefault: false);

        PrinterInfo colourFree = new(
            "EPSON-C2", "Epson Colour 2", "ESC/P", "USB003",
            IsColourCapable: true, SupportsDuplex: false,
            SupportedPaperSizes: ["A4", "A3"],
            PrinterAvailability.Online, "Ready", "unavailable", QueueLength: 1, IsDefault: false);

        PrinterInfo colourOffline = colourFree with
        {
            SystemName = "EPSON-OFF",
            DisplayName = "Epson Offline",
            Availability = PrinterAvailability.Offline,
            QueueLength = 0,
        };

        PrintJobRequest colourA3 = new(
            "j1", "/vault/x.bin", "application/pdf",
            ColorMode: "colour", PaperSize: "A3", Orientation: "portrait",
            DuplexMode: "simplex", ScalingMode: "fit", Copies: 2, PageRange: "all", DocumentName: "poster.pdf");

        // Explicit B&W printer must be rejected — never silently rerouted.
        PrinterSelectionResult explicitBw = PrinterCapabilityMatcher.SelectBestPrinter(
            [bwPrinter, colourFree], colourA3, explicitPrinterName: "HP-BW");
        Assert.Null(explicitBw.SelectedPrinter);
        Assert.Contains(explicitBw.Reasons, r => r.Contains("colour", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(explicitBw.Reasons, r => r.Contains("A3", StringComparison.OrdinalIgnoreCase));

        // Auto routing skips incompatible B&W and offline printers, picks shorter compatible queue.
        PrinterSelectionResult auto = PrinterCapabilityMatcher.SelectBestPrinter(
            [bwPrinter, colourBusy, colourFree, colourOffline], colourA3);
        Assert.NotNull(auto.SelectedPrinter);
        Assert.Equal("EPSON-C2", auto.SelectedPrinter.SystemName);

        // Duplex request on simplex-only colour printers must fail cleanly.
        PrintJobRequest colourDuplex = colourA3 with { DuplexMode = "duplex_long" };
        PrinterSelectionResult noDuplex = PrinterCapabilityMatcher.SelectBestPrinter(
            [bwPrinter, colourBusy, colourFree], colourDuplex);
        Assert.Null(noDuplex.SelectedPrinter);
    }

    [Fact]
    public void SpoolerSafetyInvariants_NeverAutoRetryAcceptedOrUncertainDispatches()
    {
        SpoolerDispatchResult accepted = SpoolerDispatchResult.Accepted(42, "spooled");
        SpoolerDispatchResult uncertain = SpoolerDispatchResult.Uncertain(42, "timeout");
        SpoolerDispatchResult rejected = SpoolerDispatchResult.Rejected("bad setting");
        SpoolerDispatchResult unavailable = SpoolerDispatchResult.Unavailable("offline");

        Assert.False(accepted.IsSafeToAutoRetry);
        Assert.False(uncertain.IsSafeToAutoRetry);
        Assert.False(rejected.IsSafeToAutoRetry);
        Assert.True(unavailable.IsSafeToAutoRetry);
    }

    [Fact]
    public async Task UnsupportedPlatformProvider_FailsHonestlyWithoutFakingPrint()
    {
        UnsupportedPlatformPrintProvider provider = new();
        PrinterInfo dummy = new(
            "SIM", "SIM", "SIM", "SIM", true, true, ["A4"],
            PrinterAvailability.Online, "Ready", "unavailable", 0, true);

        Assert.Empty(await provider.DiscoverPrintersAsync());
        SpoolerDispatchResult testPage = await provider.PrintTestPageAsync(dummy, "Shop");
        Assert.Equal(SpoolerDispatchStatus.FailedBeforeDispatch, testPage.Status);
        Assert.False(testPage.IsSafeToAutoRetry);
    }

    private static byte[] BuildMinimalPdf(int pageCount)
    {
        List<string> objects = [];
        List<int> pageObjIds = [];
        int nextId = 3;
        for (int i = 0; i < pageCount; i++)
        {
            pageObjIds.Add(nextId++);
        }

        objects.Add("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        string kids = string.Join(' ', pageObjIds.Select(id => $"{id} 0 R"));
        objects.Add($"2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {pageCount} >>\nendobj\n");
        foreach (int id in pageObjIds)
        {
            objects.Add($"{id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n");
        }

        using MemoryStream ms = new();
        byte[] header = Encoding.ASCII.GetBytes("%PDF-1.4\n");
        ms.Write(header);
        List<long> offsets = [0];
        foreach (string obj in objects)
        {
            offsets.Add(ms.Position);
            ms.Write(Encoding.ASCII.GetBytes(obj));
        }

        long xrefOffset = ms.Position;
        ms.Write(Encoding.ASCII.GetBytes($"xref\n0 {offsets.Count}\n0000000000 65535 f \n"));
        for (int i = 1; i < offsets.Count; i++)
        {
            ms.Write(Encoding.ASCII.GetBytes($"{offsets[i]:D10} 00000 n \n"));
        }

        ms.Write(Encoding.ASCII.GetBytes($"trailer\n<< /Size {offsets.Count} /Root 1 0 R >>\nstartxref\n{xrefOffset}\n%%EOF\n"));
        return ms.ToArray();
    }

    private static byte[] BuildMinimalPngHeader(uint width, uint height)
    {
        byte[] bytes = new byte[24];
        byte[] sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        sig.CopyTo(bytes, 0);
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(8, 4), 13);
        "IHDR"u8.CopyTo(bytes.AsSpan(12, 4));
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(16, 4), width);
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(20, 4), height);
        return bytes;
    }

    private static byte[] BuildMinimalJpegHeader(ushort width, ushort height)
    {
        byte[] bytes = new byte[11];
        bytes[0] = 0xFF; bytes[1] = 0xD8; // SOI
        bytes[2] = 0xFF; bytes[3] = 0xC0; // SOF0
        BinaryPrimitives.WriteUInt16BigEndian(bytes.AsSpan(4, 2), 7); // length
        bytes[6] = 8; // precision
        BinaryPrimitives.WriteUInt16BigEndian(bytes.AsSpan(7, 2), height);
        BinaryPrimitives.WriteUInt16BigEndian(bytes.AsSpan(9, 2), width);
        return bytes;
    }
}
