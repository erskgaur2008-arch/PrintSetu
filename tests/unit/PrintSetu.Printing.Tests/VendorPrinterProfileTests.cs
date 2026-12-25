using PrintSetu.Printing;

namespace PrintSetu.Printing.Tests;

public sealed class VendorPrinterProfileTests
{
    [Theory]
    [InlineData("Canon imageRUNNER ADVANCE C3525i", "Canon Generic Plus UFR II", PrinterVendor.Canon, true)]
    [InlineData("Canon G3010 series", "Canon G3010 series Printer", PrinterVendor.Canon, false)]
    [InlineData("Canon PIXMA G2020", "Canon IJ Printer Driver", PrinterVendor.Canon, false)]
    [InlineData("EPSON L3250 Series", "EPSON ESC/P-R V4 Class Driver", PrinterVendor.Epson, false)]
    [InlineData("Epson EcoTank L8050", "Epson L8050 Series", PrinterVendor.Epson, false)]
    [InlineData("Kyocera ECOSYS M2040dn", "Kyocera ECOSYS M2040dn KX", PrinterVendor.Kyocera, true)]
    [InlineData("Kyocera TASKalfa 2554ci", "Kyocera TASKalfa KPDL", PrinterVendor.Kyocera, true)]
    [InlineData("Brother DCP-L2541DW", "Brother DCP-L2541DW Printer", PrinterVendor.Brother, false)]
    [InlineData("Brother MFC-L8900CDW", "Brother BR-Script3", PrinterVendor.Brother, true)]
    [InlineData("HP LaserJet Pro MFP M428fdw", "HP Universal Printing PCL 6", PrinterVendor.Hp, true)]
    [InlineData("HP Smart Tank 580", "HP Smart Tank 580 series", PrinterVendor.Hp, false)]
    [InlineData("Konica Minolta bizhub C258", "KONICA MINOLTA Universal PCL", PrinterVendor.KonicaMinolta, true)]
    [InlineData("Microsoft Print to PDF", "Microsoft Print To PDF", PrinterVendor.Generic, false)]
    public void Resolve_ClassifiesAllSixVendorsSafelyAndDefaultsToRasterized(
        string displayName,
        string driverName,
        PrinterVendor expectedVendor,
        bool expectedRawOptInAllowed)
    {
        VendorPrinterProfile profile = VendorPrinterProfileResolver.Resolve(displayName, driverName);

        Assert.Equal(expectedVendor, profile.Vendor);
        Assert.Equal(PrinterDispatchMode.DriverRasterized, profile.DefaultDispatchMode);
        Assert.Equal(expectedRawOptInAllowed, profile.AllowsRawPdfDirectOptIn);
        Assert.Equal(VendorPrinterProfileResolver.UnverifiedHardwareStatus, profile.VerificationStatus);
        Assert.False(VendorPrinterProfileResolver.CanUseRawPdfDirect(profile, allowRawPdfDirectOptIn: false));
        Assert.Equal(expectedRawOptInAllowed, VendorPrinterProfileResolver.CanUseRawPdfDirect(profile, allowRawPdfDirectOptIn: true));
    }

    [Theory]
    [InlineData("A4 210 x 297 mm", "A4")]
    [InlineData("A4(210x297mm)", "A4")]
    [InlineData("ISO A4", "A4")]
    [InlineData("A3 297x420 mm", "A3")]
    [InlineData("Legal 8.5 x 14 in", "Legal")]
    [InlineData("Letter 8.5x11 in", "Letter")]
    [InlineData("10x15cm (4x6 in)", "4x6")]
    [InlineData("A5", "A5")]
    public void NormalizePaperSize_HandlesVendorSpecificDriverNames(string rawDriverName, string expected)
    {
        Assert.Equal(expected, VendorPrinterProfileResolver.NormalizePaperSize(rawDriverName));
    }

    [Fact]
    public void CapabilityMatcher_MatchesNormalizedVendorPaperNames()
    {
        PrinterInfo epson = new(
            SystemName: "EPSON L3250 Series",
            DisplayName: "EPSON L3250 Series",
            DriverName: "EPSON ESC/P-R V4 Class Driver",
            PortName: "USB001",
            IsColourCapable: true,
            SupportsDuplex: false,
            SupportedPaperSizes: ["A4 210 x 297 mm", "10x15cm (4x6 in)"],
            Availability: PrinterAvailability.Online,
            StatusText: "Ready",
            ConsumablesStatus: "unavailable",
            QueueLength: 0,
            IsDefault: true);

        PrintJobRequest a4Req = new("j1", "doc.pdf", "application/pdf", "colour", "A4", "portrait", "simplex", "fit", 1, "all", "Test");
        PrintJobRequest photoReq = new("j2", "photo.jpg", "image/jpeg", "colour", "4x6", "portrait", "simplex", "fit", 1, "all", "Photo");
        PrintJobRequest a3Req = new("j3", "poster.pdf", "application/pdf", "colour", "A3", "portrait", "simplex", "fit", 1, "all", "Poster");

        Assert.True(PrinterCapabilityMatcher.Evaluate(epson, a4Req).IsCompatible);
        Assert.True(PrinterCapabilityMatcher.Evaluate(epson, photoReq).IsCompatible);
        Assert.False(PrinterCapabilityMatcher.Evaluate(epson, a3Req).IsCompatible);
    }

    [Fact]
    public void PageScaleCalculator_PreservesAspectRatioAcrossScalingModes()
    {
        var (a4W, a4H) = PageScaleCalculator.GetPaperSizeMm("A4", "portrait");
        var (a3W, a3H) = PageScaleCalculator.GetPaperSizeMm("A3", "portrait");

        // Fit A4 onto A3 scales up proportionally
        PagePlacementMm fitUp = PageScaleCalculator.Calculate(a4W, a4H, a3W, a3H, "fit");
        Assert.True(fitUp.ScaleFactor > 1.4);
        Assert.InRange(fitUp.DrawWidthMm / fitUp.DrawHeightMm, (a4W / a4H) - 0.01, (a4W / a4H) + 0.01);

        // Actual size leaves A4 at exact 1:1 centered on A3
        PagePlacementMm actual = PageScaleCalculator.Calculate(a4W, a4H, a3W, a3H, "actual_size");
        Assert.Equal(1.0, actual.ScaleFactor);
        Assert.Equal(a4W, actual.DrawWidthMm, precision: 2);
        Assert.Equal((a3W - a4W) / 2.0, actual.DrawXMm, precision: 2);

        // Shrink oversized leaves A4 on A3 at 1:1, but shrinks A3 onto A4 proportionally
        PagePlacementMm noUpscale = PageScaleCalculator.Calculate(a4W, a4H, a3W, a3H, "shrink_oversized");
        Assert.Equal(1.0, noUpscale.ScaleFactor);

        PagePlacementMm shrunk = PageScaleCalculator.Calculate(a3W, a3H, a4W, a4H, "shrink_oversized");
        Assert.True(shrunk.ScaleFactor < 0.72);
        Assert.True(shrunk.DrawWidthMm <= a4W + 0.001);
        Assert.True(shrunk.DrawHeightMm <= a4H + 0.001);
    }

    [Fact]
    public async Task WindowsSpoolerProvider_BlocksRawPdfWithoutRasterAdapterOnConsumerPrinters()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        WindowsSpoolerPrintProvider provider = new(rasterAdapter: null, allowRawPdfDirect: true);
        PrinterInfo epson = new(
            "EPSON L3250 Series", "EPSON L3250 Series", "EPSON ESC/P-R", "USB001",
            true, false, ["A4"], PrinterAvailability.Online, "Ready", "unavailable", 0, true);

        SpoolerDispatchResult res = await provider.PrintTestPageAsync(epson, "Test Shop");
        Assert.Equal(SpoolerDispatchStatus.FailedBeforeDispatch, res.Status);
        Assert.False(res.IsSafeToAutoRetry);
    }

    [Fact]
    public void TryLoadRasterAdapterFromDirectory_ReturnsNullWhenMissing()
    {
        string missingDir = Path.Combine(Path.GetTempPath(), $"printsetu-missing-{Guid.NewGuid():N}");
        Assert.Null(PrintProviderFactory.TryLoadRasterAdapterFromDirectory(missingDir));
        Assert.Null(PrintProviderFactory.TryLoadRasterAdapterFromDirectory(string.Empty));
    }

    [Fact]
    public async Task WindowsSpoolerProvider_DelegatesToRasterAdapterForAllVendors()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        FakeRasterAdapter fake = new();
        WindowsSpoolerPrintProvider provider = new(fake, allowRawPdfDirect: false);
        PrinterInfo canon = new(
            "Canon G3010", "Canon G3010", "Canon IJ Printer Driver", "USB001",
            true, false, ["A4 210 x 297 mm"], PrinterAvailability.Online, "Ready", "unavailable", 0, true);

        SpoolerDispatchResult res = await provider.PrintTestPageAsync(canon, "Bharat Print");
        Assert.Equal(SpoolerDispatchStatus.AcceptedBySpooler, res.Status);
        Assert.Equal(1, fake.CallCount);
        Assert.Equal(PrinterVendor.Canon, fake.LastVendor);
    }

    private sealed class FakeRasterAdapter : IDocumentRasterPrintAdapter
    {
        public int CallCount { get; private set; }
        public PrinterVendor LastVendor { get; private set; }

        public Task<SpoolerDispatchResult> PrintRasterizedAsync(
            PrinterInfo targetPrinter,
            PrintJobRequest request,
            VendorPrinterProfile profile,
            CancellationToken cancellationToken = default)
        {
            CallCount++;
            LastVendor = profile.Vendor;
            return Task.FromResult(SpoolerDispatchResult.Accepted(0, "fake raster accepted"));
        }
    }
}
