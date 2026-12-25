namespace PrintSetu.Core.Tests;

public sealed class PassportAndIdLayoutTests
{
    [Fact]
    public void ComputePassportSheet_India35x45OnA4_FitsExpectedGridAndRespectsMargin()
    {
        PassportPhotoPreset india = PassportAndIdLayoutEngine.BuiltInPresets[0];
        PassportSheetLayout sheet = PassportAndIdLayoutEngine.ComputePassportSheet(india);

        Assert.Equal("in_domestic_35x45", sheet.PresetCode);
        Assert.True(sheet.Columns >= 4);
        Assert.True(sheet.Rows >= 5);
        Assert.Equal(sheet.Columns * sheet.Rows, sheet.PhotoCount);
        Assert.All(sheet.Placements, box =>
        {
            Assert.True(box.XPx >= 0 && box.YPx >= 0);
            Assert.True(box.XPx + box.WidthPx <= sheet.SheetWidthPx);
            Assert.True(box.YPx + box.HeightPx <= sheet.SheetHeightPx);
        });
        Assert.Contains("cannot guarantee", sheet.Disclaimer, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ComputePassportSheet_RespectsRequestedCopiesCap()
    {
        PassportPhotoPreset oci = PassportAndIdLayoutEngine.BuiltInPresets[1];
        PassportSheetLayout sheet = PassportAndIdLayoutEngine.ComputePassportSheet(oci, requestedCopies: 8);
        Assert.Equal(8, sheet.PhotoCount);
        Assert.Equal(8, sheet.Placements.Count);
    }

    [Fact]
    public void ComputeIdFrontBackA4_CentersCardsWithoutOverlap()
    {
        IdCardSheetLayout layout = PassportAndIdLayoutEngine.ComputeIdFrontBackA4();
        Assert.Equal(layout.FrontBox.XPx, layout.BackBox.XPx);
        Assert.True(layout.FrontBox.YPx + layout.FrontBox.HeightPx < layout.BackBox.YPx);
        Assert.True(layout.BackBox.YPx + layout.BackBox.HeightPx <= layout.SheetHeightPx);
    }

    [Fact]
    public void OrderQuadCorners_SortsArbitraryPointsDeterministically()
    {
        Point2D[] scrambled =
        [
            new(100, 200), // BR
            new(10, 15),   // TL
            new(105, 12),  // TR
            new(8, 195),   // BL
        ];

        OrderedQuad quad = PassportAndIdLayoutEngine.OrderQuadCorners(scrambled);
        Assert.Equal(new Point2D(10, 15), quad.TopLeft);
        Assert.Equal(new Point2D(105, 12), quad.TopRight);
        Assert.Equal(new Point2D(100, 200), quad.BottomRight);
        Assert.Equal(new Point2D(8, 195), quad.BottomLeft);
    }
}
