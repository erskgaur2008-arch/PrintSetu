using System.Globalization;
using System.Text.RegularExpressions;

namespace PrintSetu.Core;

/// <summary>
/// Builds standard NPCI UPI payment intent URIs strictly from server-authoritative integer paise.
/// Does NOT verify payment settlement — staff confirmation or gateway server verification is still required.
/// </summary>
public static partial class UpiQrPayloadBuilder
{
    [GeneratedRegex(@"^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$")]
    private static partial Regex VpaRegex();

    public static (bool Ok, string? Uri, string? ErrorMessage) Build(
        string vpa,
        string payeeName,
        long amountPaise,
        string transactionRef,
        string note)
    {
        if (string.IsNullOrWhiteSpace(vpa) || !VpaRegex().IsMatch(vpa.Trim()))
        {
            return (false, null, "Invalid UPI ID (VPA) format.");
        }

        if (amountPaise <= 0)
        {
            return (false, null, "UPI payment amount must be positive.");
        }

        string safeName = string.IsNullOrWhiteSpace(payeeName) ? "PrintSetu Shop" : payeeName.Trim();
        string formattedAmount = FormatPaisePlain(amountPaise);
        string safeRef = Uri.EscapeDataString((transactionRef ?? string.Empty).Trim());
        string safeNote = Uri.EscapeDataString((note ?? string.Empty).Trim());

        string uri =
            $"upi://pay?pa={Uri.EscapeDataString(vpa.Trim())}" +
            $"&pn={Uri.EscapeDataString(safeName)}" +
            $"&am={formattedAmount}&cu=INR&tr={safeRef}&tn={safeNote}";

        return (true, uri, null);
    }

    private static string FormatPaisePlain(long paise)
    {
        long major = paise / 100;
        long minor = paise % 100;
        return string.Format(CultureInfo.InvariantCulture, "{0}.{1:D2}", major, minor);
    }
}
