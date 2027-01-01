using PrintSetu.Printing;
using Xunit;

namespace PrintSetu.Printing.Tests;

public sealed class VirtualPrinterFilterTests
{
    [Theory]
    [InlineData("Microsoft XPS Document Writer", "Microsoft XPS Document Writer v4", "PORTPROMPT:")]
    [InlineData("Microsoft Print to PDF", "Microsoft Print To PDF", "PORTPROMPT:")]
    [InlineData("Fax", "Microsoft Shared Fax Driver", "SHRFAX:")]
    [InlineData("OneNote (Desktop)", "Send to Microsoft OneNote 16 Driver", "nul:")]
    [InlineData("Send To OneNote 2016", "Send to Microsoft OneNote 16 Driver", "nul:")]
    [InlineData("Adobe PDF", "Adobe PDF Converter", "Documents\\*.pdf")]
    [InlineData("Brother PC-FAX v.2.2", "Brother PC-FAX", "USB001")]
    [InlineData("HP OfficeJet Pro Fax", "HP Fax Driver", "USB002")]
    [InlineData("AnyDesk Printer", "AnyDesk v4 Printer Driver", "PORTPROMPT:")]
    [InlineData("PDFCreator", "PDFCreator", "pdfcmon")]
    [InlineData("Custom Virtual Queue", "Some Driver", "FILE:")]
    public void IsVirtualPrinter_ReturnsTrueForVirtualQueues(string name, string driver, string port)
    {
        Assert.True(VirtualPrinterFilter.IsVirtualPrinter(name, driver, port));
    }

    [Theory]
    [InlineData("Brother HL-3150CDN series", "Brother HL-3150CDN series", "USB001")]
    [InlineData("HP LaserJet Pro MFP M428fdw", "HP Universal Printing PCL 6", "192.168.1.50")]
    [InlineData("Canon G2010 series", "Canon G2010 series", "USB002")]
    [InlineData("EPSON L3250 Series", "EPSON L3250 Series", "WSD-1234")]
    [InlineData("Kyocera ECOSYS M2040dn", "Kyocera ECOSYS M2040dn KX", "192.168.1.60")]
    [InlineData("KONICA MINOLTA bizhub C224e", "KONICA MINOLTA C364SeriesPCL", "192.168.1.70")]
    public void IsVirtualPrinter_ReturnsFalseForPhysicalPrinters(string name, string driver, string port)
    {
        Assert.False(VirtualPrinterFilter.IsVirtualPrinter(name, driver, port));
    }

    [Fact]
    public void FilterPhysicalPrinters_RemovesVirtualQueuesAndKeepsRealPrinters()
    {
        PrinterInfo[] input =
        [
            Make("Microsoft XPS Document Writer", "Microsoft XPS Document Writer v4", "PORTPROMPT:", false),
            Make("Microsoft Print to PDF", "Microsoft Print To PDF", "PORTPROMPT:", false),
            Make("Fax", "Microsoft Shared Fax Driver", "SHRFAX:", false),
            Make("Brother HL-3150CDN series", "Brother HL-3150CDN series", "USB001", true),
        ];

        IReadOnlyList<PrinterInfo> result = VirtualPrinterFilter.FilterPhysicalPrinters(input);

        Assert.Single(result);
        Assert.Equal("Brother HL-3150CDN series", result[0].DisplayName);
        Assert.True(result[0].IsDefault);
    }

    private static PrinterInfo Make(string name, string driver, string port, bool isDefault) =>
        new(
            SystemName: name,
            DisplayName: name,
            DriverName: driver,
            PortName: port,
            IsColourCapable: true,
            SupportsDuplex: false,
            SupportedPaperSizes: ["A4"],
            Availability: PrinterAvailability.Online,
            StatusText: "Online",
            ConsumablesStatus: "unavailable",
            QueueLength: 0,
            IsDefault: isDefault);
}
