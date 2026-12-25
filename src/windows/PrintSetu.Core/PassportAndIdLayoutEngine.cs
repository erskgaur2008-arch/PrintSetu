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
        int maxCount = cols * rows;
        int count = requestedCopies.HasValue ? Math.Clamp(requestedCopies.Value, 0, maxCount) : maxCount;

        List<PhotoPlacementPx> placements = new(count);
        for (int i = 0; i < count; i++)
        {
            int r = i / cols;
            int c = i % cols;
            int x = marginPx + (c * (photoWPx + gapPx));
            int y = marginPx + (r * (photoHPx + gapPx));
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
