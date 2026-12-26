namespace PrintSetu.Core;

public sealed record PassportPhotoPreset(
    string Code,
    string Label,
    double WidthMm,
    double HeightMm,
    string DefaultBackgroundHex,
    string Disclaimer);

public sealed record PhotoPlacementPx(int Index, int XPx, int YPx, int WidthPx, int HeightPx);

public sealed record PassportSheetLayout(
    string PresetCode,
    string SheetSize,
    int Dpi,
    int SheetWidthPx,
    int SheetHeightPx,
    int Columns,
    int Rows,
    int PhotoCount,
    IReadOnlyList<PhotoPlacementPx> Placements,
    string Disclaimer);

public sealed record Point2D(double X, double Y);

public sealed record OrderedQuad(Point2D TopLeft, Point2D TopRight, Point2D BottomRight, Point2D BottomLeft);

public sealed record IdCardSheetLayout(
    int Dpi,
    int SheetWidthPx,
    int SheetHeightPx,
    PhotoPlacementPx FrontBox,
    PhotoPlacementPx BackBox);

/// <summary>
/// Deterministic 300-DPI layout calculators for Passport Photos and Front/Back ID cards (Phases 13).
/// Pure local computation — zero mandatory cloud AI dependency.
/// Official acceptance of any photo is never guaranteed.
/// </summary>
public static class PassportAndIdLayoutEngine
{
    private const double MmPerInch = 25.4;

    public const string AcceptanceDisclaimer =
        "Verify dimensions, background colour, and head framing against current official guidelines before submission. PrintSetu cannot guarantee official acceptance.";

    public static readonly IReadOnlyList<PassportPhotoPreset> BuiltInPresets =
    [
        new("in_domestic_35x45", "India Passport / Visa (35 × 45 mm)", 35.0, 45.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_oci_51x51", "India Overseas / OCI (51 × 51 mm / 2 × 2 in)", 51.0, 51.0, "#FFFFFF", AcceptanceDisclaimer),
        new("custom_blue_35x45", "Standard ID — Blue Background (35 × 45 mm)", 35.0, 45.0, "#1D4ED8", AcceptanceDisclaimer),
        new("in_stamp_20x25", "Stamp Size (20 × 25 mm)", 20.0, 25.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_stamp_25x30", "Large Stamp Size (25 × 30 mm)", 25.0, 30.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_pan_25x35", "PAN Card / Form (25 × 35 mm)", 25.0, 35.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_exam_30x40", "Exam / Admit Card (30 × 40 mm)", 30.0, 40.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_dl_35x40", "Driving Licence / Voter ID (35 × 40 mm)", 35.0, 40.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_joint_45x35", "Joint / Couple Photo (45 × 35 mm)", 45.0, 35.0, "#FFFFFF", AcceptanceDisclaimer),
        new("in_joint_50x35", "Joint Large Photo (50 × 35 mm)", 50.0, 35.0, "#FFFFFF", AcceptanceDisclaimer),
        new("photo_wallet_64x89", "Wallet Size (2.5 × 3.5 in / 63.5 × 88.9 mm)", 63.5, 88.9, "#FFFFFF", AcceptanceDisclaimer),
        new("photo_4r_102x152", "4R Postcard (4 × 6 in / 101.6 × 152.4 mm)", 101.6, 152.4, "#FFFFFF", AcceptanceDisclaimer),
        new("photo_5r_127x178", "5R Portrait (5 × 7 in / 127 × 177.8 mm)", 127.0, 177.8, "#FFFFFF", AcceptanceDisclaimer),
        new("photo_6r_152x203", "6R Frame (6 × 8 in / 152.4 × 203.2 mm)", 152.4, 203.2, "#FFFFFF", AcceptanceDisclaimer),
        new("photo_8r_203x254", "8R Wall Frame (8 × 10 in / 203.2 × 254 mm)", 203.2, 254.0, "#FFFFFF", AcceptanceDisclaimer),
    ];

    public static PassportSheetLayout ComputePassportSheet(
        PassportPhotoPreset preset,
        double sheetWidthMm = 210.0,
        double sheetHeightMm = 297.0,
        string sheetName = "A4",
        int dpi = 300,
        double marginMm = 8.0,
        double gapMm = 4.0,
        int? requestedCopies = null)
    {
        ArgumentNullException.ThrowIfNull(preset);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(dpi);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(preset.WidthMm);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(preset.HeightMm);

        int sheetWidthPx = MmToPx(sheetWidthMm, dpi);
        int sheetHeightPx = MmToPx(sheetHeightMm, dpi);
        int photoWPx = MmToPx(preset.WidthMm, dpi);
        int photoHPx = MmToPx(preset.HeightMm, dpi);
        int marginPx = MmToPx(marginMm, dpi);
        int gapPx = MmToPx(gapMm, dpi);

        int usableW = Math.Max(0, sheetWidthPx - (2 * marginPx));
        int usableH = Math.Max(0, sheetHeightPx - (2 * marginPx));

        int cols = usableW >= photoWPx ? ((usableW + gapPx) / (photoWPx + gapPx)) : 0;
        int rows = usableH >= photoHPx ? ((usableH + gapPx) / (photoHPx + gapPx)) : 0;
        bool borderlessSingle = (cols == 0 || rows == 0) && photoWPx <= sheetWidthPx && photoHPx <= sheetHeightPx;
        if (borderlessSingle)
        {
            cols = 1;
            rows = 1;
        }

        int maxCount = cols * rows;
        int count = requestedCopies.HasValue ? Math.Clamp(requestedCopies.Value, 0, maxCount) : maxCount;
        int startX = borderlessSingle ? Math.Max(0, (sheetWidthPx - photoWPx) / 2) : marginPx;
        int startY = borderlessSingle ? Math.Max(0, (sheetHeightPx - photoHPx) / 2) : marginPx;

        List<PhotoPlacementPx> placements = new(count);
        for (int i = 0; i < count; i++)
        {
            int r = i / cols;
            int c = i % cols;
            int x = startX + (c * (photoWPx + gapPx));
            int y = startY + (r * (photoHPx + gapPx));
            placements.Add(new PhotoPlacementPx(i + 1, x, y, photoWPx, photoHPx));
        }

        return new PassportSheetLayout(
            preset.Code, sheetName, dpi, sheetWidthPx, sheetHeightPx,
            cols, rows, count, placements, preset.Disclaimer);
    }

    /// <summary>
    /// Places front and back sides of a standard ISO/IEC 7810 ID-1 card (85.6 × 53.98 mm)
    /// centered vertically on an A4 sheet at 300 DPI.
    /// </summary>
    public static IdCardSheetLayout ComputeIdFrontBackA4(
        double cardWidthMm = 85.6,
        double cardHeightMm = 54.0,
        double verticalGapMm = 16.0,
        int dpi = 300)
    {
        int sheetW = MmToPx(210.0, dpi);
        int sheetH = MmToPx(297.0, dpi);
        int cardW = MmToPx(cardWidthMm, dpi);
        int cardH = MmToPx(cardHeightMm, dpi);
        int gap = MmToPx(verticalGapMm, dpi);

        int x = (sheetW - cardW) / 2;
        int totalBlockH = (2 * cardH) + gap;
        int startY = Math.Max(0, (sheetH - totalBlockH) / 2);

        return new IdCardSheetLayout(
            dpi,
            sheetW,
            sheetH,
            FrontBox: new PhotoPlacementPx(1, x, startY, cardW, cardH),
            BackBox: new PhotoPlacementPx(2, x, startY + cardH + gap, cardW, cardH));
    }

    /// <summary>
    /// Deterministically orders 4 arbitrary corner points into [TL, TR, BR, BL]
    /// for manual/auto ID perspective correction.
    /// </summary>
    public static OrderedQuad OrderQuadCorners(IReadOnlyList<Point2D> points)
    {
        ArgumentNullException.ThrowIfNull(points);
        if (points.Count != 4)
        {
            throw new ArgumentException("Exactly 4 corner points are required.", nameof(points));
        }

        Point2D tl = points.OrderBy(p => p.X + p.Y).First();
        Point2D br = points.OrderByDescending(p => p.X + p.Y).First();
        Point2D tr = points.OrderBy(p => p.Y - p.X).First();
        Point2D bl = points.OrderByDescending(p => p.Y - p.X).First();

        return new OrderedQuad(tl, tr, br, bl);
    }

    public static int MmToPx(double mm, int dpi) => (int)Math.Round((mm / MmPerInch) * dpi, MidpointRounding.AwayFromZero);
}
