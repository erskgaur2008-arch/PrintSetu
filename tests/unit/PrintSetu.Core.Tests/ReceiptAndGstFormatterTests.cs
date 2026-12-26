using PrintSetu.Core;
using Xunit;

namespace PrintSetu.Core.Tests;

public sealed class ReceiptAndGstFormatterTests
{
    [Fact]
    public void CalculateGst_InclusiveIntraState_SplitsCgstAndSgstWithoutDrift()
    {
        // Rs. 118.00 inclusive of 18% GST -> taxable Rs. 100.00, CGST 9.00, SGST 9.00
        GstBreakdown gst = ReceiptAndGstFormatter.CalculateGst(11800, 18, isTaxInclusive: true, isInterState: false);
        Assert.Equal(10000, gst.TaxableAmountPaise);
        Assert.Equal(900, gst.CgstPaise);
        Assert.Equal(900, gst.SgstPaise);
        Assert.Equal(0, gst.IgstPaise);
        Assert.Equal(11800, gst.GrandTotalPaise);
        Assert.Equal(gst.TotalTaxPaise, gst.CgstPaise + gst.SgstPaise);
    }

    [Fact]
    public void CalculateGst_ExclusiveInterState_AddsIgst()
    {
        GstBreakdown gst = ReceiptAndGstFormatter.CalculateGst(5000, 12, isTaxInclusive: false, isInterState: true);
        Assert.Equal(5000, gst.TaxableAmountPaise);
        Assert.Equal(600, gst.IgstPaise);
        Assert.Equal(0, gst.CgstPaise);
        Assert.Equal(0, gst.SgstPaise);
        Assert.Equal(5600, gst.GrandTotalPaise);
    }

    [Fact]
    public void CalculateGst_OddPaise_PreservesTotal()
    {
        GstBreakdown gst = ReceiptAndGstFormatter.CalculateGst(1001, 18, isTaxInclusive: true, isInterState: false);
        Assert.Equal(gst.GrandTotalPaise, gst.TaxableAmountPaise + gst.CgstPaise + gst.SgstPaise);
        Assert.Equal(1001, gst.GrandTotalPaise);
    }

    [Fact]
    public void FormatThermalReceipt_RespectsPaperWidthAndIncludesGstDetails()
    {
        GstBreakdown gst = ReceiptAndGstFormatter.CalculateGst(11800, 18, isTaxInclusive: true, isInterState: false);
        ReceiptDocument doc = new(
            ShopName: "Sharma Digital Prints",
            ShopAddress: "Main Market, Delhi",
            ShopPhone: "9876543210",
            Gstin: "07abcde1234f1z5",
            InvoiceNumber: "INV-2026-001",
            JobNumber: "PS-1042",
            IssuedAtUtc: DateTimeOffset.Parse("2026-12-26T10:00:00Z", System.Globalization.CultureInfo.InvariantCulture),
            Items: [new ReceiptLineItem("A4 Color Print", 4, 2950)],
            Gst: gst,
            PaymentStatus: "paid",
            PaymentMethod: "upi_qr",
            PaymentReference: "436123456789");

        string slip58 = ReceiptAndGstFormatter.FormatThermalReceipt(doc, 58);
        Assert.Contains("TAX INVOICE", slip58);
        Assert.Contains("GSTIN: 07ABCDE1234F1Z5", slip58);
        Assert.Contains("CGST (9%)", slip58);
        Assert.Contains("SGST (9%)", slip58);
        Assert.Contains("436123456789", slip58);
        Assert.All(slip58.Split('\n'), line => Assert.True(line.TrimEnd('\r').Length <= 32, $"Line exceeded 32 cols: '{line}'"));
    }

    [Fact]
    public void FormatHtmlInvoice_EscapesUntrustedFields()
    {
        GstBreakdown gst = ReceiptAndGstFormatter.CalculateGst(2000, 0);
        ReceiptDocument doc = new(
            ShopName: "<script>alert(1)</script>Shop",
            ShopAddress: "Addr",
            ShopPhone: "",
            Gstin: null,
            InvoiceNumber: "INV-1",
            JobNumber: "PS-1",
            IssuedAtUtc: DateTimeOffset.UtcNow,
            Items: [new ReceiptLineItem("Doc <b>print</b>", 1, 2000)],
            Gst: gst,
            PaymentStatus: "paid",
            PaymentMethod: "cash",
            PaymentReference: null);

        string html = ReceiptAndGstFormatter.FormatHtmlInvoice(doc);
        Assert.DoesNotContain("<script>", html);
        Assert.Contains("&lt;script&gt;", html);
        Assert.Contains("&lt;b&gt;print&lt;/b&gt;", html);
    }

    [Fact]
    public void FormatDailyClosingThermal_OutputsCashAndUpiTotals()
    {
        string text = ReceiptAndGstFormatter.FormatDailyClosingThermal(
            "Sharma Prints",
            "2026-12-26",
            12,
            new Dictionary<string, int> { ["completed"] = 10, ["pending"] = 2 },
            45000,
            5000,
            40000,
            new Dictionary<string, long> { ["cash"] = 15000, ["upi_qr"] = 30000 },
            paperWidthMm: 58);

        Assert.Contains("DAILY CLOSING REPORT", text);
        Assert.Contains("Mode: CASH", text);
        Assert.Contains("Mode: UPI_QR", text);
        Assert.Contains("Rs.400.00", text);
    }
}
