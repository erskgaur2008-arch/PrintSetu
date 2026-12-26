import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PHOTO_PRESETS,
  SHEET_SPECS,
  computeIdFrontBackA4,
  computeImageDrawRect,
  computePassportSheet,
  mmToPx,
} from './sheetLayout';

describe('sheetLayout 300-DPI calculators', () => {
  it('converts millimeters to 300-DPI pixels matching PassportAndIdLayoutEngine', () => {
    expect(mmToPx(210, 300)).toBe(2480);
    expect(mmToPx(297, 300)).toBe(3508);
    expect(mmToPx(35, 300)).toBe(413);
    expect(mmToPx(45, 300)).toBe(531);
    expect(mmToPx(85.6, 300)).toBe(1011);
    expect(mmToPx(54, 300)).toBe(638);
  });

  it('lays out India 35x45mm passport photos on A4 and 4x6 sheets and clamps copy count', () => {
    const preset = BUILT_IN_PHOTO_PRESETS[0]; // 35 x 45 mm
    const sheet4x6 = computePassportSheet(preset, SHEET_SPECS['4x6'], 300);
    expect(sheet4x6.sheetWidthPx).toBe(1200);
    expect(sheet4x6.sheetHeightPx).toBe(1800);
    expect(sheet4x6.columns).toBe(2);
    expect(sheet4x6.rows).toBe(3);
    expect(sheet4x6.maxPhotoCount).toBe(6);
    expect(sheet4x6.placements).toHaveLength(6);

    const a4Full = computePassportSheet(preset, SHEET_SPECS.A4, 300);
    expect(a4Full.columns).toBe(5);
    expect(a4Full.rows).toBe(5);
    expect(a4Full.maxPhotoCount).toBe(25);

    const a4Limited = computePassportSheet(preset, SHEET_SPECS.A4, 300, 12);
    expect(a4Limited.photoCount).toBe(12);
    expect(a4Limited.placements).toHaveLength(12);

    const a4Clamped = computePassportSheet(preset, SHEET_SPECS.A4, 300, 999);
    expect(a4Clamped.photoCount).toBe(a4Full.maxPhotoCount);
  });

  it('centers ID card front and back boxes vertically on A4 with 16mm gap', () => {
    const layout = computeIdFrontBackA4(85.6, 54.0, 16.0, 300);
    expect(layout.sheetWidthPx).toBe(2480);
    expect(layout.sheetHeightPx).toBe(3508);
    expect(layout.frontBox.widthPx).toBe(1011);
    expect(layout.frontBox.heightPx).toBe(638);
    expect(layout.frontBox.xPx).toBe(layout.backBox.xPx);
    expect(layout.backBox.yPx - (layout.frontBox.yPx + layout.frontBox.heightPx)).toBe(mmToPx(16, 300));
    // Horizontally centered within 1px rounding tolerance.
    expect(Math.abs(layout.frontBox.xPx * 2 + layout.frontBox.widthPx - layout.sheetWidthPx)).toBeLessThanOrEqual(1);
  });

  it('computes cover and contain draw rects with safe zoom clamping', () => {
    const cover = computeImageDrawRect(1000, 500, 400, 400, 'cover', {
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(cover.drawW).toBe(800);
    expect(cover.drawH).toBe(400);
    expect(cover.drawX).toBe(-200);
    expect(cover.drawY).toBe(0);

    const contain = computeImageDrawRect(1000, 500, 400, 400, 'contain', {
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(contain.drawW).toBe(400);
    expect(contain.drawH).toBe(200);
    expect(contain.drawX).toBe(0);
    expect(contain.drawY).toBe(100);
  });
});
