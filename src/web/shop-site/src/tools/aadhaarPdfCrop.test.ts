import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AADHAAR_RATIOS,
  DEFAULT_EPAN_RATIOS,
  DEFAULT_EVOTER_RATIOS,
  detectAadhaarCardsFromRgba,
  detectEPanCardsFromRgba,
  detectEVoterCardsFromRgba,
  detectIdCardsFromPdfRgba,
} from './aadhaarPdfCrop';

function makeSyntheticEAadhaar(width = 1224, height = 1584, options: {
  includeBorders?: boolean;
  includeCutLine?: boolean;
  includeRedBand?: boolean;
  includeDecoyDashRow?: boolean;
} = {}): Uint8ClampedArray {
  const {
    includeBorders = true,
    includeCutLine = true,
    includeRedBand = true,
    includeDecoyDashRow = true,
  } = options;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255); // white background

  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };

  const outerLeft = Math.round(width * DEFAULT_AADHAAR_RATIOS.outerLeft);
  const innerLeft = Math.round(width * DEFAULT_AADHAAR_RATIOS.innerLeft);
  const innerRight = Math.round(width * DEFAULT_AADHAAR_RATIOS.innerRight);
  const outerRight = Math.round(width * DEFAULT_AADHAAR_RATIOS.outerRight);
  const topY = Math.round(height * 0.136);
  const cutY = Math.round(height * DEFAULT_AADHAAR_RATIOS.cutLineY);
  const bottomY = Math.round(height * DEFAULT_AADHAAR_RATIOS.outerBottomY);

  if (includeBorders) {
    for (const vx of [outerLeft, innerLeft, innerRight, outerRight]) {
      for (let y = topY; y <= bottomY; y++) {
        setPx(vx, y, 30, 30, 30);
        setPx(vx + 1, y, 30, 30, 30);
      }
    }
    for (let x = outerLeft; x <= outerRight; x++) {
      setPx(x, topY, 30, 30, 30);
      setPx(x, bottomY, 30, 30, 30);
      setPx(x, bottomY - 1, 30, 30, 30);
    }
    // Decoy vertical border from upper-letter Information box (must NOT shift back.x)
    const decoyV = Math.round(width * 0.538);
    for (let y = topY; y <= Math.round(height * 0.68); y++) {
      setPx(decoyV, y, 40, 40, 40);
    }
  }

  if (includeCutLine) {
    for (let x = outerLeft; x <= outerRight; x++) {
      if (Math.floor((x - outerLeft) / 6) % 2 === 0) {
        setPx(x, cutY, 40, 40, 40);
      }
    }
  }

  if (includeDecoyDashRow) {
    // Simulated dense text row slightly below cutY (should NOT beat the real cut line!)
    const decoyY = Math.round(height * 0.748);
    for (let x = outerLeft + 20; x <= outerRight - 20; x++) {
      if (Math.floor(x / 5) % 4 === 0) {
        setPx(x, decoyY, 50, 50, 50);
      }
    }
  }

  if (includeRedBand) {
    const redY = Math.round(height * 0.9091);
    for (let y = redY - 2; y <= redY + 2; y++) {
      for (let x = outerLeft + 4; x <= innerLeft - 4; x++) setPx(x, y, 220, 30, 30);
      for (let x = innerRight + 4; x <= outerRight - 4; x++) setPx(x, y, 220, 30, 30);
    }
  }

  return data;
}

function makeSyntheticEPan(width = 1200, height = 1697, tinted = true): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);

  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };

  const outerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.outerLeft);
  const innerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.innerLeft);
  const innerRight = Math.round(width * DEFAULT_EPAN_RATIOS.innerRight);
  const outerRight = Math.round(width * DEFAULT_EPAN_RATIOS.outerRight);
  const topY = Math.round(height * DEFAULT_EPAN_RATIOS.topY);
  const bottomY = Math.round(height * DEFAULT_EPAN_RATIOS.bottomY);

  if (tinted) {
    for (let y = topY; y <= bottomY; y++) {
      for (let x = outerLeft; x <= innerLeft; x++) setPx(x, y, 195, 224, 245);
      for (let x = innerRight; x <= outerRight; x++) setPx(x, y, 195, 224, 245);
    }
  } else {
    for (const [x0, x1] of [[outerLeft, innerLeft], [innerRight, outerRight]]) {
      for (let x = x0; x <= x1; x++) {
        setPx(x, topY, 35, 35, 35);
        setPx(x, topY + 1, 35, 35, 35);
        setPx(x, bottomY, 35, 35, 35);
        setPx(x, bottomY - 1, 35, 35, 35);
      }
      for (let y = topY; y <= bottomY; y++) {
        setPx(x0, y, 35, 35, 35);
        setPx(x0 + 1, y, 35, 35, 35);
        setPx(x1, y, 35, 35, 35);
        setPx(x1 - 1, y, 35, 35, 35);
      }
    }
  }
  return data;
}

describe('aadhaarPdfCrop detector', () => {
  it('detects exact Front and Back e-Aadhaar cards from borders + dashed cut line despite decoy text row', () => {
    const data = makeSyntheticEAadhaar(1224, 1584);
    const res = detectAadhaarCardsFromRgba(data, 1224, 1584);
    expect(res).not.toBeNull();
    expect(res!.documentType).toBe('aadhaar');
    expect(res!.method).toBe('borders_and_cutline');
    expect(Math.abs(res!.cutLineY - 1144)).toBeLessThanOrEqual(4);
    expect(Math.abs(res!.outerBottomY - 1468)).toBeLessThanOrEqual(4);
    expect(res!.front.width).toBeGreaterThan(490);
    expect(res!.front.width).toBeLessThan(510);
    expect(res!.back.width).toBeGreaterThan(490);
    expect(res!.back.width).toBeLessThan(510);
    // Both cards closely match ISO ID-1 aspect ratio (1.5858)
    const frontAspect = res!.front.width / res!.front.height;
    const backAspect = res!.back.width / res!.back.height;
    expect(frontAspect).toBeGreaterThan(1.48);
    expect(frontAspect).toBeLessThan(1.66);
    expect(backAspect).toBeGreaterThan(1.48);
    expect(backAspect).toBeLessThan(1.66);
    expect(res!.confidence).toBeGreaterThan(0.9);
  });

  it('falls back cleanly to UIDAI red bottom band when outer borders are missing', () => {
    const data = makeSyntheticEAadhaar(1224, 1584, {
      includeBorders: false,
      includeCutLine: false,
      includeDecoyDashRow: false,
      includeRedBand: true,
    });
    const res = detectAadhaarCardsFromRgba(data, 1224, 1584);
    expect(res).not.toBeNull();
    expect(res!.method).toBe('red_band_fallback');
    expect(res!.front.height).toBeGreaterThan(280);
    expect(res!.back.height).toBeGreaterThan(280);
  });

  it('detects tinted NSDL/UTIITSL e-PAN Front and Back cards accurately', () => {
    const data = makeSyntheticEPan(1200, 1697, true);
    const res = detectEPanCardsFromRgba(data, 1200, 1697);
    expect(res).not.toBeNull();
    expect(res!.documentType).toBe('epan');
    expect(res!.method).toBe('epan_tinted_cards');
    const frontAspect = res!.front.width / res!.front.height;
    const backAspect = res!.back.width / res!.back.height;
    expect(frontAspect).toBeGreaterThan(1.45);
    expect(frontAspect).toBeLessThan(1.75);
    expect(backAspect).toBeGreaterThan(1.45);
    expect(backAspect).toBeLessThan(1.75);
    expect(res!.confidence).toBeGreaterThan(0.85);
  });

  it('detects bordered B&W e-PAN Front and Back cards accurately', () => {
    const data = makeSyntheticEPan(1200, 1697, false);
    const res = detectEPanCardsFromRgba(data, 1200, 1697);
    expect(res).not.toBeNull();
    expect(res!.documentType).toBe('epan');
    expect(res!.method).toBe('epan_card_boxes');
    expect(res!.front.width).toBeGreaterThan(480);
    expect(res!.back.width).toBeGreaterThan(480);
  });

  it('detects bordered top-row ECI e-EPIC Voter ID Front and Back cards accurately', () => {
    const width = 1200;
    const height = 1697;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(255);
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    };
    const ol = Math.round(width * DEFAULT_EVOTER_RATIOS.outerLeft);
    const il = Math.round(width * DEFAULT_EVOTER_RATIOS.innerLeft);
    const ir = Math.round(width * DEFAULT_EVOTER_RATIOS.innerRight);
    const or = Math.round(width * DEFAULT_EVOTER_RATIOS.outerRight);
    const topY = Math.round(height * DEFAULT_EVOTER_RATIOS.topY);
    const botY = Math.round(height * DEFAULT_EVOTER_RATIOS.bottomY);
    for (const [x0, x1] of [[ol, il], [ir, or]]) {
      for (let x = x0; x <= x1; x++) {
        setPx(x, topY, 45, 45, 45);
        setPx(x, topY + 1, 45, 45, 45);
        setPx(x, botY, 45, 45, 45);
        setPx(x, botY - 1, 45, 45, 45);
      }
      for (let y = topY; y <= botY; y++) {
        setPx(x0, y, 45, 45, 45);
        setPx(x0 + 1, y, 45, 45, 45);
        setPx(x1, y, 45, 45, 45);
        setPx(x1 - 1, y, 45, 45, 45);
      }
    }

    const res = detectEVoterCardsFromRgba(data, width, height);
    expect(res).not.toBeNull();
    expect(res!.documentType).toBe('evoter');
    expect(res!.method).toBe('evoter_card_boxes');
    expect(res!.cutLineY).toBeLessThan(height * 0.45);
    expect(res!.front.width / res!.front.height).toBeGreaterThan(1.42);
    expect(res!.front.width / res!.front.height).toBeLessThan(1.75);
    expect(res!.confidence).toBeGreaterThan(0.9);

    const autoRes = detectIdCardsFromPdfRgba(data, width, height, 'auto');
    expect(autoRes?.documentType).toBe('evoter');
  });

  it('detects pastel-tinted e-EPIC Voter ID Front and Back cards accurately', () => {
    const width = 1200;
    const height = 1697;
    const data = new Uint8ClampedArray(width * height * 4);
    data.fill(255);
    const ol = Math.round(width * DEFAULT_EVOTER_RATIOS.outerLeft);
    const il = Math.round(width * DEFAULT_EVOTER_RATIOS.innerLeft);
    const ir = Math.round(width * DEFAULT_EVOTER_RATIOS.innerRight);
    const or = Math.round(width * DEFAULT_EVOTER_RATIOS.outerRight);
    const topY = Math.round(height * DEFAULT_EVOTER_RATIOS.topY);
    const botY = Math.round(height * DEFAULT_EVOTER_RATIOS.bottomY);
    for (let y = topY; y <= botY; y++) {
      for (let x = ol; x <= il; x++) {
        const i = (y * width + x) * 4;
        data[i] = 248;
        data[i + 1] = 232;
        data[i + 2] = 212;
        data[i + 3] = 255;
      }
      for (let x = ir; x <= or; x++) {
        const i = (y * width + x) * 4;
        data[i] = 248;
        data[i + 1] = 232;
        data[i + 2] = 212;
        data[i + 3] = 255;
      }
    }

    const res = detectEVoterCardsFromRgba(data, width, height);
    expect(res).not.toBeNull();
    expect(res!.documentType).toBe('evoter');
    expect(res!.method).toBe('evoter_tinted_cards');
    expect(res!.confidence).toBeGreaterThan(0.8);
  });

  it('auto mode selects e-Aadhaar or e-PAN correctly', () => {
    const aadhaar = detectIdCardsFromPdfRgba(makeSyntheticEAadhaar(1224, 1584), 1224, 1584, 'auto');
    expect(aadhaar?.documentType).toBe('aadhaar');

    const epan = detectIdCardsFromPdfRgba(makeSyntheticEPan(1200, 1697, true), 1200, 1697, 'auto');
    expect(epan?.documentType).toBe('epan');
  });

  it('returns null for blank/non-Aadhaar pages', () => {
    const blank = new Uint8ClampedArray(800 * 1100 * 4).fill(255);
    expect(detectAadhaarCardsFromRgba(blank, 800, 1100)).toBeNull();
    expect(detectEPanCardsFromRgba(blank, 800, 1100)).toBeNull();
    expect(detectEVoterCardsFromRgba(blank, 800, 1100)).toBeNull();
  });
});
