using System.Globalization;
using System.Text;

namespace PrintSetu.Printing;

/// <summary>
/// Generates a real, self-contained single-page A4 PDF test sheet for printer verification.
/// Zero external libraries required.
/// </summary>
public static class TestPageGenerator
{
    public static byte[] CreateTestPagePdf(string shopName, string printerName, DateTimeOffset utcNow)
    {
        string safeShop = EscapePdfText(string.IsNullOrWhiteSpace(shopName) ? "PrintMantra Shop" : shopName);
        string safePrinter = EscapePdfText(string.IsNullOrWhiteSpace(printerName) ? "Unknown Printer" : printerName);
        string safeTimestamp = EscapePdfText(utcNow.ToString("yyyy-MM-dd HH:mm:ss 'UTC'", CultureInfo.InvariantCulture));

        // A4 = 595 x 842 pt with 36 pt border rectangle and diagnostic text lines.
        string content = string.Join(
            '\n',
            "0.5 w 36 36 523 770 re S",
            "BT",
            "/F1 20 Tf 72 740 Td (PrintMantra Diagnostic Test Page) Tj",
            "/F1 12 Tf 0 -30 Td (Shop: " + safeShop + ") Tj",
            "0 -20 Td (Printer: " + safePrinter + ") Tj",
            "0 -20 Td (Generated: " + safeTimestamp + ") Tj",
            "0 -30 Td (If the border around this page is intact on all four edges,) Tj",
            "0 -18 Td (A4 margins and basic spooler transport succeeded.) Tj",
            "ET");

        byte[] contentBytes = Encoding.ASCII.GetBytes(content);

        string[] objects =
        [
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
            "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
            $"5 0 obj\n<< /Length {contentBytes.Length} >>\nstream\n{content}\nendstream\nendobj\n",
        ];

        using MemoryStream ms = new();
        WriteAscii(ms, "%PDF-1.4\n");

        List<long> offsets = [0];
        foreach (string obj in objects)
        {
            offsets.Add(ms.Position);
            WriteAscii(ms, obj);
        }

        long xrefOffset = ms.Position;
        WriteAscii(ms, $"xref\n0 {offsets.Count}\n");
        WriteAscii(ms, "0000000000 65535 f \n");
        for (int i = 1; i < offsets.Count; i++)
        {
            WriteAscii(ms, $"{offsets[i]:D10} 00000 n \n");
        }

        WriteAscii(ms, $"trailer\n<< /Size {offsets.Count} /Root 1 0 R >>\nstartxref\n{xrefOffset}\n%%EOF\n");
        return ms.ToArray();
    }

    private static string EscapePdfText(string input)
    {
        StringBuilder sb = new(input.Length);
        foreach (char c in input)
        {
            if (c is '\\' or '(' or ')')
            {
                sb.Append('\\');
            }

            // Keep PDF Type1 Helvetica content strictly printable ASCII.
            sb.Append(c is >= ' ' and <= '~' ? c : '?');
        }

        return sb.ToString();
    }

    private static void WriteAscii(Stream stream, string text)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(text);
        stream.Write(bytes, 0, bytes.Length);
    }
}
