namespace PrintSetu.Printing;

public enum PrinterVendor
{
    Generic = 0,
    Canon = 1,
    Epson = 2,
    Kyocera = 3,
    Brother = 4,
    Hp = 5,
    KonicaMinolta = 6,
}

public enum PrinterDispatchMode
{
    /// <summary>
    /// Default safe path (ADR 0009): rasterize pages via Windows.Data.Pdf / GDI or XPS
    /// and spool through the official vendor Windows driver.
    /// </summary>
    DriverRasterized = 0,

    /// <summary>
    /// Explicit opt-in only for verified enterprise PS/KPDL/PDF-direct queues.
    /// Never used for consumer ink-tank, GDI, or host-based printers.
    /// </summary>
    RawPdfDirect = 1,
}

public sealed record VendorPrinterProfile(
    PrinterVendor Vendor,
    string VendorDisplayName,
    string DriverFamily,
    PrinterDispatchMode DefaultDispatchMode,
    bool AllowsRawPdfDirectOptIn,
    string VerificationStatus,
    string Notes);

public sealed record PagePlacementMm(
    double DrawXMm,
    double DrawYMm,
    double DrawWidthMm,
    double DrawHeightMm,
    double ScaleFactor);

/// <summary>
/// Platform adapter that renders PDF/image pages (e.g., Windows.Data.Pdf on Windows 10/11)
/// onto the target Windows printer driver using GDI/XPS print APIs (ADR 0009).
/// Kept behind an interface so PrintSetu.Printing stays cross-platform and AGPL-free.
/// </summary>
public interface IDocumentRasterPrintAdapter
{
    Task<SpoolerDispatchResult> PrintRasterizedAsync(
        PrinterInfo targetPrinter,
        PrintJobRequest request,
        VendorPrinterProfile profile,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Deterministic multi-vendor printer driver profile resolver and paper-size normalizer
/// covering Canon, Epson, Kyocera, Brother, HP, and Konica Minolta (ADR 0009).
/// All profiles honestly report VerificationStatus = "unverified_hardware" until physically tested.
/// </summary>
public static class VendorPrinterProfileResolver
{
    public const string UnverifiedHardwareStatus = "unverified_hardware";

    public static VendorPrinterProfile Resolve(string displayName, string driverName, string portName = "")
    {
        string combined = $"{displayName} {driverName} {portName}";

        if (ContainsAny(combined, "konica", "minolta", "bizhub"))
        {
            bool enterpriseDirect = ContainsAny(combined, "bizhub", "ps", "postscript", "universal");
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.KonicaMinolta,
                VendorDisplayName: "Konica Minolta",
                DriverFamily: DetectDriverFamily(driverName, "PCL6 / PS"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: enterpriseDirect,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: "Use official Konica Minolta PCL6/PS driver. Physical verification required per bizhub model.");
        }

        if (ContainsAny(combined, "kyocera", "ecosys", "taskalfa", "kpdl"))
        {
            bool enterpriseDirect = ContainsAny(combined, "kpdl", "taskalfa", "ecosys", "ps", "postscript");
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.Kyocera,
                VendorDisplayName: "Kyocera",
                DriverFamily: DetectDriverFamily(driverName, "KX / KPDL / PCL6"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: enterpriseDirect,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: "Use official Kyocera KX driver. KPDL/enterprise queues may opt into PDF-direct only after paper tests.");
        }

        if (ContainsAny(combined, "canon", "imagerunner", "pixma", "ufr ii", "ufr2", "lbp"))
        {
            bool isConsumerInk = ContainsAny(combined, "pixma", "g1", "g2", "g3", "g4", "g5", "g6", "inkjet", "ij ");
            bool enterpriseDirect = !isConsumerInk && ContainsAny(combined, "imagerunner", "ufr", "ps", "postscript", "ir ");
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.Canon,
                VendorDisplayName: "Canon",
                DriverFamily: DetectDriverFamily(driverName, isConsumerInk ? "IJ GDI" : "UFR II / PCL6"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: enterpriseDirect,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: isConsumerInk
                    ? "Canon ink-tank/PIXMA queues require rasterized driver printing (raw PDF blocked)."
                    : "Use Canon UFR II/Generic Plus driver. Verify duplex/colour flags on physical hardware.");
        }

        if (ContainsAny(combined, "epson", "ecotank", "esc/p", "workforce", "surecolor", "l3150", "l3250", "l8050", "l3210", "l130"))
        {
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.Epson,
                VendorDisplayName: "Epson",
                DriverFamily: DetectDriverFamily(driverName, "ESC/P-R"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: false,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: "Epson EcoTank/L-series queues require rasterized driver printing (raw PDF blocked).");
        }

        if (ContainsAny(combined, "brother", "br-script", "mfc-", "dcp-", "hl-"))
        {
            bool enterpriseDirect = ContainsAny(combined, "br-script", "postscript");
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.Brother,
                VendorDisplayName: "Brother",
                DriverFamily: DetectDriverFamily(driverName, "PCL6 / BR-Script / GDI"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: enterpriseDirect,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: "Use official Brother driver. Verify GDI vs BR-Script capability flags physically.");
        }

        if (ContainsAny(combined, "hewlett", "laserjet", "smart tank", "deskjet", "officejet", "pagewide", "hp "))
        {
            bool isConsumerInk = ContainsAny(combined, "smart tank", "deskjet", "ink tank", "envy");
            bool enterpriseDirect = !isConsumerInk && ContainsAny(combined, "laserjet", "pagewide", "upd", "ps", "postscript");
            return new VendorPrinterProfile(
                Vendor: PrinterVendor.Hp,
                VendorDisplayName: "HP",
                DriverFamily: DetectDriverFamily(driverName, isConsumerInk ? "IJ GDI" : "PCL6 / UPD / PS"),
                DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
                AllowsRawPdfDirectOptIn: enterpriseDirect,
                VerificationStatus: UnverifiedHardwareStatus,
                Notes: isConsumerInk
                    ? "HP Smart Tank/DeskJet queues require rasterized driver printing (raw PDF blocked)."
                    : "Use HP PCL6/UPD driver. Verify tray selection and duplex on physical hardware.");
        }

        return new VendorPrinterProfile(
            Vendor: PrinterVendor.Generic,
            VendorDisplayName: "Generic / Virtual",
            DriverFamily: DetectDriverFamily(driverName, "OS Inbox"),
            DefaultDispatchMode: PrinterDispatchMode.DriverRasterized,
            AllowsRawPdfDirectOptIn: false,
            VerificationStatus: UnverifiedHardwareStatus,
            Notes: "Unclassified driver/virtual queue. Always rasterize via Windows driver; never send raw PDF bytes.");
    }

    public static bool CanUseRawPdfDirect(VendorPrinterProfile profile, bool allowRawPdfDirectOptIn)
    {
        ArgumentNullException.ThrowIfNull(profile);
        return allowRawPdfDirectOptIn && profile.AllowsRawPdfDirectOptIn;
    }

    /// <summary>
    /// Normalizes vendor-specific Windows paper names (e.g. "A4 210 x 297 mm", "A4(210x297mm)",
    /// "ISO A4", "10x15cm (4x6 in)", "Legal 8.5 x 14 in") to canonical PrintSetu size tokens.
    /// </summary>
    public static string NormalizePaperSize(string rawName)
    {
        if (string.IsNullOrWhiteSpace(rawName))
        {
            return string.Empty;
        }

        string normalized = rawName.Trim().ToUpperInvariant();
        string compact = normalized
            .Replace(" ", string.Empty, StringComparison.Ordinal)
            .Replace("(", string.Empty, StringComparison.Ordinal)
            .Replace(")", string.Empty, StringComparison.Ordinal)
            .Replace("-", string.Empty, StringComparison.Ordinal)
            .Replace("×", "X", StringComparison.Ordinal);

        if (compact.Contains("A3", StringComparison.Ordinal) || compact.Contains("297X420", StringComparison.Ordinal))
        {
            return "A3";
        }

        if (compact.Contains("A4", StringComparison.Ordinal) || compact.Contains("210X297", StringComparison.Ordinal))
        {
            return "A4";
        }

        if (compact.Contains("A5", StringComparison.Ordinal) || compact.Contains("148X210", StringComparison.Ordinal))
        {
            return "A5";
        }

        if (compact.Contains("LEGAL", StringComparison.Ordinal) || compact.Contains("8.5X14", StringComparison.Ordinal) || compact.Contains("216X356", StringComparison.Ordinal))
        {
            return "Legal";
        }

        if (compact.Contains("LETTER", StringComparison.Ordinal) || compact.Contains("8.5X11", StringComparison.Ordinal) || compact.Contains("216X279", StringComparison.Ordinal))
        {
            return "Letter";
        }

        if (compact.Contains("4X6", StringComparison.Ordinal) || compact.Contains("10X15", StringComparison.Ordinal) || compact.Contains("102X152", StringComparison.Ordinal) || compact.Contains("POSTCARD", StringComparison.Ordinal))
        {
            return "4x6";
        }

        return rawName.Trim();
    }

    private static string DetectDriverFamily(string driverName, string fallback)
    {
        if (string.IsNullOrWhiteSpace(driverName))
        {
            return fallback;
        }

        string upper = driverName.ToUpperInvariant();
        if (upper.Contains("UFR", StringComparison.Ordinal))
        {
            return "UFR II";
        }

        if (upper.Contains("KPDL", StringComparison.Ordinal))
        {
            return "KPDL (PostScript)";
        }

        if (upper.Contains("KX", StringComparison.Ordinal))
        {
            return "KX Driver";
        }

        if (upper.Contains("BR-SCRIPT", StringComparison.Ordinal))
        {
            return "BR-Script (PostScript)";
        }

        if (upper.Contains("ESC/P", StringComparison.Ordinal))
        {
            return "ESC/P-R";
        }

        if (upper.Contains("PCL6", StringComparison.Ordinal) || upper.Contains("PCL 6", StringComparison.Ordinal))
        {
            return "PCL6";
        }

        if (upper.Contains("POSTSCRIPT", StringComparison.Ordinal) || upper.Contains(" PS", StringComparison.Ordinal))
        {
            return "PostScript";
        }

        return fallback;
    }

    private static bool ContainsAny(string haystack, params string[] needles) =>
        needles.Any(n => haystack.Contains(n, StringComparison.OrdinalIgnoreCase));
}

/// <summary>
/// Computes aspect-ratio-preserving millimeter page placement geometry for Fit, Actual Size,
/// and Shrink Oversized scaling modes prior to driver-rasterized printing (ADR 0009).
/// </summary>
public static class PageScaleCalculator
{
    public static (double WidthMm, double HeightMm) GetPaperSizeMm(string paperSize, string orientation = "portrait")
    {
        string canonical = VendorPrinterProfileResolver.NormalizePaperSize(paperSize);
        (double w, double h) = canonical switch
        {
            "A3" => (297.0, 420.0),
            "A4" => (210.0, 297.0),
            "A5" => (148.0, 210.0),
            "Legal" => (215.9, 355.6),
            "Letter" => (215.9, 279.4),
            "4x6" => (101.6, 152.4),
            _ => throw new ArgumentException($"Unsupported paper size '{paperSize}'.", nameof(paperSize)),
        };

        return string.Equals(orientation, "landscape", StringComparison.OrdinalIgnoreCase)
            ? (h, w)
            : (w, h);
    }

    public static PagePlacementMm Calculate(
        double sourceWidthMm,
        double sourceHeightMm,
        double targetWidthMm,
        double targetHeightMm,
        string scalingMode)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(sourceWidthMm);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(sourceHeightMm);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(targetWidthMm);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(targetHeightMm);

        double fitScale = Math.Min(targetWidthMm / sourceWidthMm, targetHeightMm / sourceHeightMm);
        string mode = (scalingMode ?? "fit").Trim().ToLowerInvariant();

        double scale = mode switch
        {
            "fit" or "fit_to_page" => fitScale,
            "actual" or "actual_size" => 1.0,
            "shrink" or "shrink_oversized" => Math.Min(1.0, fitScale),
            _ => throw new ArgumentException($"Unsupported scaling mode '{scalingMode}'.", nameof(scalingMode)),
        };

        double drawWidth = sourceWidthMm * scale;
        double drawHeight = sourceHeightMm * scale;
        double drawX = (targetWidthMm - drawWidth) / 2.0;
        double drawY = (targetHeightMm - drawHeight) / 2.0;

        return new PagePlacementMm(drawX, drawY, drawWidth, drawHeight, scale);
    }
}
