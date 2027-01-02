using System.Globalization;
using System.Net;
using System.Text;

namespace PrintSetu.Core;

public sealed record ReceiptLineItem(
    string Description,
    int Quantity,
    long UnitAmountPaise,
    string SacCode = "998912");

public sealed record GstBreakdown(
    long TaxableAmountPaise,
    int GstRatePercent,
    bool IsTaxInclusive,
    bool IsInterState,
    long CgstPaise,
    long SgstPaise,
    long IgstPaise,
    long TotalTaxPaise,
    long GrandTotalPaise);

public sealed record ReceiptDocument(
    string ShopName,
    string ShopAddress,
    string ShopPhone,
    string? Gstin,
    string InvoiceNumber,
    string JobNumber,
    DateTimeOffset IssuedAtUtc,
    IReadOnlyList<ReceiptLineItem> Items,
    GstBreakdown Gst,
    string PaymentStatus,
    string PaymentMethod,
    string? PaymentReference,
    string FooterMessage = "Thank you for printing with us!");

/// <summary>
/// Pure integer-paise Indian GST calculator and offline 58mm/80mm thermal + HTML tax invoice formatter.
/// Zero floating-point arithmetic drift and strict HTML encoding to prevent XSS.
/// </summary>
public static class ReceiptAndGstFormatter
{
    public const string PrintingSacCode = "998912";
    private static readonly TimeSpan IstOffset = TimeSpan.FromMinutes(330);

    public static GstBreakdown CalculateGst(
        long amountPaise,
        int gstRatePercent,
        bool isTaxInclusive = true,
        bool isInterState = false)
    {
        if (amountPaise < 0)
        {
            throw new ArgumentOutOfRangeException(nameof(amountPaise), "Amount cannot be negative.");
        }

        int rate = Math.Clamp(gstRatePercent, 0, 28);
        if (rate == 0 || amountPaise == 0)
        {
            return new GstBreakdown(amountPaise, rate, isTaxInclusive, isInterState, 0, 0, 0, 0, amountPaise);
        }

        long taxablePaise;
        long totalTaxPaise;
        long grandTotalPaise;

        if (isTaxInclusive)
        {
            grandTotalPaise = amountPaise;
            taxablePaise = (long)Math.Round(
                (decimal)amountPaise * 100m / (100m + rate),
                0,
                MidpointRounding.AwayFromZero);
            totalTaxPaise = grandTotalPaise - taxablePaise;
        }
        else
        {
            taxablePaise = amountPaise;
            totalTaxPaise = (long)Math.Round(
                (decimal)amountPaise * rate / 100m,
                0,
                MidpointRounding.AwayFromZero);
            grandTotalPaise = taxablePaise + totalTaxPaise;
        }

        long cgstPaise = 0;
        long sgstPaise = 0;
        long igstPaise = 0;
        if (isInterState)
        {
            igstPaise = totalTaxPaise;
        }
        else
        {
            cgstPaise = totalTaxPaise / 2;
            sgstPaise = totalTaxPaise - cgstPaise;
        }

        return new GstBreakdown(
            TaxableAmountPaise: taxablePaise,
            GstRatePercent: rate,
            IsTaxInclusive: isTaxInclusive,
            IsInterState: isInterState,
            CgstPaise: cgstPaise,
            SgstPaise: sgstPaise,
            IgstPaise: igstPaise,
            TotalTaxPaise: totalTaxPaise,
            GrandTotalPaise: grandTotalPaise);
    }

    public static string FormatThermalReceipt(ReceiptDocument doc, int paperWidthMm = 80)
    {
        ArgumentNullException.ThrowIfNull(doc);
        int width = paperWidthMm <= 58 ? 32 : 48;
        string sep = new('-', width);
        StringBuilder sb = new();

        sb.AppendLine(Center(doc.ShopName, width));
        if (!string.IsNullOrWhiteSpace(doc.ShopAddress))
        {
            sb.AppendLine(Center(doc.ShopAddress, width));
        }

        if (!string.IsNullOrWhiteSpace(doc.ShopPhone))
        {
            sb.AppendLine(Center($"Ph: {doc.ShopPhone.Trim()}", width));
        }

        if (!string.IsNullOrWhiteSpace(doc.Gstin))
        {
            sb.AppendLine(Center($"GSTIN: {doc.Gstin.Trim().ToUpperInvariant()}", width));
        }

        sb.AppendLine(sep);
        sb.AppendLine(Center(doc.Gst.GstRatePercent > 0 ? "TAX INVOICE" : "PRINT RECEIPT", width));
        sb.AppendLine(sep);

        DateTimeOffset ist = doc.IssuedAtUtc.ToOffset(IstOffset);
        sb.AppendLine(LeftRight($"Inv: {doc.InvoiceNumber}", ist.ToString("dd-MM-yy HH:mm", CultureInfo.InvariantCulture), width));
        sb.AppendLine(CultureInfo.InvariantCulture, $"Job: {doc.JobNumber}");
        sb.AppendLine(sep);

        foreach (ReceiptLineItem item in doc.Items)
        {
            long lineTotal = checked(item.Quantity * item.UnitAmountPaise);
            string qtyPart = item.Quantity > 1 ? $" x{item.Quantity}" : string.Empty;
            string left = $"{item.Description.Trim()}{qtyPart}";
            sb.AppendLine(LeftRight(left, FormatInr(lineTotal), width));
            if (doc.Gst.GstRatePercent > 0 && !string.IsNullOrWhiteSpace(item.SacCode))
            {
                sb.AppendLine(CultureInfo.InvariantCulture, $"  SAC: {item.SacCode}");
            }
        }

        sb.AppendLine(sep);
        if (doc.Gst.GstRatePercent > 0)
        {
            sb.AppendLine(LeftRight("Taxable Value", FormatInr(doc.Gst.TaxableAmountPaise), width));
            if (doc.Gst.IsInterState)
            {
                sb.AppendLine(LeftRight($"IGST ({doc.Gst.GstRatePercent}%)", FormatInr(doc.Gst.IgstPaise), width));
            }
            else
            {
                string half = (doc.Gst.GstRatePercent / 2m).ToString("0.#", CultureInfo.InvariantCulture);
                sb.AppendLine(LeftRight($"CGST ({half}%)", FormatInr(doc.Gst.CgstPaise), width));
                sb.AppendLine(LeftRight($"SGST ({half}%)", FormatInr(doc.Gst.SgstPaise), width));
            }
        }

        sb.AppendLine(LeftRight("TOTAL", FormatInr(doc.Gst.GrandTotalPaise), width));
        sb.AppendLine(sep);
        sb.AppendLine(LeftRight("Status", doc.PaymentStatus.ToUpperInvariant(), width));
        if (!string.IsNullOrWhiteSpace(doc.PaymentMethod))
        {
            sb.AppendLine(LeftRight("Mode", doc.PaymentMethod.ToUpperInvariant(), width));
        }

        if (!string.IsNullOrWhiteSpace(doc.PaymentReference))
        {
            sb.AppendLine(CultureInfo.InvariantCulture, $"Ref/UTR: {doc.PaymentReference.Trim()}");
        }

        sb.AppendLine(sep);
        sb.AppendLine(Center(doc.FooterMessage, width));
        sb.AppendLine(Center("Powered by PrintMantra", width));
        return sb.ToString();
    }

    public static string FormatHtmlInvoice(ReceiptDocument doc)
    {
        ArgumentNullException.ThrowIfNull(doc);
        static string H(string? s) => WebUtility.HtmlEncode(s ?? string.Empty);

        DateTimeOffset ist = doc.IssuedAtUtc.ToOffset(IstOffset);
        string title = doc.Gst.GstRatePercent > 0 ? "TAX INVOICE" : "PRINT RECEIPT";
        StringBuilder rows = new();
        foreach (ReceiptLineItem item in doc.Items)
        {
            long lineTotal = checked(item.Quantity * item.UnitAmountPaise);
            rows.Append("<tr>")
                .Append("<td>").Append(H(item.Description)).Append("</td>")
                .Append("<td class=\"num\">").Append(H(item.SacCode)).Append("</td>")
                .Append("<td class=\"num\">").Append(item.Quantity.ToString(CultureInfo.InvariantCulture)).Append("</td>")
                .Append("<td class=\"num\">").Append(H(FormatInr(item.UnitAmountPaise))).Append("</td>")
                .Append("<td class=\"num\">").Append(H(FormatInr(lineTotal))).Append("</td>")
                .Append("</tr>");
        }

        StringBuilder taxRows = new();
        if (doc.Gst.GstRatePercent > 0)
        {
            taxRows.Append("<tr><td colspan=\"4\" class=\"num\">Taxable Value</td><td class=\"num\">")
                .Append(H(FormatInr(doc.Gst.TaxableAmountPaise))).Append("</td></tr>");
            if (doc.Gst.IsInterState)
            {
                taxRows.Append("<tr><td colspan=\"4\" class=\"num\">IGST (")
                    .Append(doc.Gst.GstRatePercent.ToString(CultureInfo.InvariantCulture))
                    .Append("%)</td><td class=\"num\">").Append(H(FormatInr(doc.Gst.IgstPaise))).Append("</td></tr>");
            }
            else
            {
                string half = (doc.Gst.GstRatePercent / 2m).ToString("0.#", CultureInfo.InvariantCulture);
                taxRows.Append("<tr><td colspan=\"4\" class=\"num\">CGST (").Append(H(half)).Append("%)</td><td class=\"num\">")
                    .Append(H(FormatInr(doc.Gst.CgstPaise))).Append("</td></tr>");
                taxRows.Append("<tr><td colspan=\"4\" class=\"num\">SGST (").Append(H(half)).Append("%)</td><td class=\"num\">")
                    .Append(H(FormatInr(doc.Gst.SgstPaise))).Append("</td></tr>");
            }
        }

        string gstinLine = string.IsNullOrWhiteSpace(doc.Gstin)
            ? string.Empty
            : $"<div>GSTIN: <strong>{H(doc.Gstin.Trim().ToUpperInvariant())}</strong></div>";
        string refLine = string.IsNullOrWhiteSpace(doc.PaymentReference)
            ? string.Empty
            : $"<div>UTR / Ref: <strong>{H(doc.PaymentReference.Trim())}</strong></div>";

        return $$"""
            <!doctype html>
            <html lang="en">
            <head>
              <meta charset="utf-8" />
              <title>{{H(title)}} — {{H(doc.InvoiceNumber)}}</title>
              <style>
                body { font-family: system-ui, -apple-system, sans-serif; color: #162321; margin: 24px; background: #f4f7f6; }
                .inv { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #d7e2df; border-radius: 10px; padding: 24px; }
                h1 { margin: 0; font-size: 22px; color: #0f5f56; }
                .meta { display: flex; justify-content: space-between; margin: 14px 0 18px; font-size: 13px; color: #405450; gap: 12px; flex-wrap: wrap; }
                table { width: 100%; border-collapse: collapse; font-size: 13px; }
                th, td { border-bottom: 1px solid #e6eeec; padding: 8px 6px; text-align: left; }
                th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
                .total td { font-weight: 700; font-size: 15px; border-top: 2px solid #0f5f56; border-bottom: none; }
                .foot { margin-top: 18px; font-size: 12px; color: #526864; text-align: center; }
                @media print { body { background: #fff; margin: 0; } .inv { border: none; padding: 0; } }
              </style>
            </head>
            <body>
              <div class="inv">
                <h1>{{H(doc.ShopName)}}</h1>
                <div style="font-size:13px;color:#405450;margin-top:4px;">{{H(doc.ShopAddress)}} {{(string.IsNullOrWhiteSpace(doc.ShopPhone) ? string.Empty : $"• Ph: {H(doc.ShopPhone)}")}}</div>
                {{gstinLine}}
                <div class="meta">
                  <div><strong>{{H(title)}}</strong><br/>Invoice: {{H(doc.InvoiceNumber)}}<br/>Job: {{H(doc.JobNumber)}}</div>
                  <div style="text-align:right;">Date (IST): {{H(ist.ToString("dd MMM yyyy, hh:mm tt", CultureInfo.InvariantCulture))}}<br/>Status: <strong>{{H(doc.PaymentStatus.ToUpperInvariant())}}</strong> ({{H(doc.PaymentMethod.ToUpperInvariant())}})</div>
                </div>
                {{refLine}}
                <table>
                  <thead><tr><th>Description</th><th class="num">SAC</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
                  <tbody>
                    {{rows}}
                    {{taxRows}}
                    <tr class="total"><td colspan="4" class="num">Grand Total</td><td class="num">{{H(FormatInr(doc.Gst.GrandTotalPaise))}}</td></tr>
                  </tbody>
                </table>
                <div class="foot">{{H(doc.FooterMessage)}} • Powered by PrintMantra</div>
              </div>
            </body>
            </html>
            """;
    }

    public static string FormatDailyClosingThermal(
        string shopName,
        string dateUtc,
        int totalOrders,
        IReadOnlyDictionary<string, int> ordersByStatus,
        long grossPaise,
        long refundedPaise,
        long netPaise,
        IReadOnlyDictionary<string, long> collectedByMethodPaise,
        int paperWidthMm = 80)
    {
        int width = paperWidthMm <= 58 ? 32 : 48;
        string sep = new('-', width);
        StringBuilder sb = new();
        sb.AppendLine(Center(shopName, width));
        sb.AppendLine(Center("DAILY CLOSING REPORT", width));
        sb.AppendLine(Center(dateUtc, width));
        sb.AppendLine(sep);
        sb.AppendLine(LeftRight("Total Orders", totalOrders.ToString(CultureInfo.InvariantCulture), width));
        foreach (KeyValuePair<string, int> kv in ordersByStatus.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            sb.AppendLine(LeftRight($"  {kv.Key}", kv.Value.ToString(CultureInfo.InvariantCulture), width));
        }

        sb.AppendLine(sep);
        foreach (KeyValuePair<string, long> kv in collectedByMethodPaise.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            sb.AppendLine(LeftRight($"Mode: {kv.Key.ToUpperInvariant()}", FormatInr(kv.Value), width));
        }

        sb.AppendLine(sep);
        sb.AppendLine(LeftRight("Gross Collected", FormatInr(grossPaise), width));
        sb.AppendLine(LeftRight("Refunded", FormatInr(refundedPaise), width));
        sb.AppendLine(LeftRight("NET COLLECTED", FormatInr(netPaise), width));
        sb.AppendLine(sep);
        sb.AppendLine(Center("Offline SQLite Ledger • PrintMantra", width));
        return sb.ToString();
    }

    public static string FormatInr(long paise)
    {
        bool neg = paise < 0;
        long abs = Math.Abs(paise);
        long rupees = abs / 100;
        long frac = abs % 100;
        return string.Format(CultureInfo.InvariantCulture, "{0}Rs.{1}.{2:D2}", neg ? "-" : string.Empty, rupees, frac);
    }

    private static string Center(string text, int width)
    {
        string t = (text ?? string.Empty).Trim();
        if (t.Length >= width)
        {
            return t[..width];
        }

        int pad = (width - t.Length) / 2;
        return new string(' ', pad) + t;
    }

    private static string LeftRight(string left, string right, int width)
    {
        string l = (left ?? string.Empty).TrimEnd();
        string r = (right ?? string.Empty).Trim();
        int maxLeft = Math.Max(1, width - r.Length - 1);
        if (l.Length > maxLeft)
        {
            l = l[..maxLeft];
        }

        int spaces = Math.Max(1, width - l.Length - r.Length);
        return l + new string(' ', spaces) + r;
    }
}
