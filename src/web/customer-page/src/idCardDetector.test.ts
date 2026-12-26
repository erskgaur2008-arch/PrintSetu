import { describe, expect, it } from 'vitest';
import {
  autoEnhanceLevelsImageData,
  detectIdCardCropFromImageData,
  rotatedCropToQuad,
} from './idCardDetector';

function makeImg(w: number, h: number, rgb: [number, number, number]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const j = i * 4;
    data[j] = rgb[0];
    data[j + 1] = rgb[1];
    data[j + 2] = rgb[2];
    data[j + 3] = 255;
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
}

function drawRotatedCard(
  img: ImageData,
  cx: number,
  cy: number,
  cw: number,
  ch: number,
  angleDeg: number,
  rgb: [number, number, number],
): void {
  const rad = (angleDeg * Math.PI) / 180;
  const cs = Math.cos(-rad);
  const sn = Math.sin(-rad);
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * cs - dy * sn;
      const ly = dx * sn + dy * cs;
      if (Math.abs(lx) <= cw / 2 && Math.abs(ly) <= ch / 2) {
        const j = (y * img.width + x) * 4;
        img.data[j] = rgb[0];
        img.data[j + 1] = rgb[1];
        img.data[j + 2] = rgb[2];
      }
    }
  }
}

describe('idCardDetector 3-stage pipeline', () => {
  it('detects a tilted ISO ID-1 card and estimates its tilt angle accurately', () => {
    const img = makeImg(220, 180, [48, 42, 38]); // dark wooden desk
    drawRotatedCard(img, 110, 90, 128, 81, 14, [242, 240, 236]); // tilted 14° card

    const crop = detectIdCardCropFromImageData(img);
    expect(crop).not.toBeNull();
    expect(Math.abs(crop!.cx - 110)).toBeLessThanOrEqual(4);
    expect(Math.abs(crop!.cy - 90)).toBeLessThanOrEqual(4);
    expect(Math.abs(crop!.width - 128)).toBeLessThanOrEqual(6);
    expect(Math.abs(crop!.height - 81)).toBeLessThanOrEqual(6);
    const angleDeg = (crop!.angleRad * 180) / Math.PI;
    expect(Math.abs(angleDeg - 14)).toBeLessThanOrEqual(4);

    const quad = rotatedCropToQuad(crop!);
    expect(quad.topLeft.x).toBeLessThan(quad.topRight.x);
    expect(quad.topLeft.y).toBeLessThan(quad.bottomLeft.y);
  });

  it('falls back to bright low-saturation detection on cluttered/patterned background', () => {
    const img = makeImg(200, 160, [80, 60, 45]);
    // Add noisy background stripes simulating a cluttered table/bag.
    for (let y = 0; y < img.height; y += 1) {
      for (let x = 0; x < img.width; x += 1) {
        if ((x + y) % 12 < 6) {
          const j = (y * img.width + x) * 4;
          img.data[j] = 155;
          img.data[j + 1] = 110;
          img.data[j + 2] = 65;
        }
      }
    }
    // White card in center.
    drawRotatedCard(img, 100, 80, 110, 70, 0, [245, 244, 240]);

    const crop = detectIdCardCropFromImageData(img);
    expect(crop).not.toBeNull();
    expect(Math.abs(crop!.cx - 100)).toBeLessThanOrEqual(6);
    expect(Math.abs(crop!.cy - 80)).toBeLessThanOrEqual(6);
  });

  it('lifts dark low-contrast photos via autoEnhanceLevelsImageData', () => {
    const img = makeImg(60, 60, [60, 60, 60]);
    drawRotatedCard(img, 30, 30, 30, 20, 0, [110, 110, 110]);
    const enhanced = autoEnhanceLevelsImageData(img);
    // Darker background stays dark while card highlights brighten dramatically.
    const centerIdx = (30 * 60 + 30) * 4;
    expect(enhanced.data[centerIdx]).toBeGreaterThan(200);
    expect(enhanced.data[0]).toBeLessThan(40);
  });

  it('ignores bright pastel corner mat and finds shadowed card touching left edge in portrait frame', () => {
    const w = 232;
    const h = 512;
    const img = makeImg(w, h, [58, 33, 25]); // dark brown bottom mat

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const j = (y * w + x) * 4;
        const weave = ((x + y) % 7 < 3 ? 10 : -10);
        if (y < 230 && x > w * 0.52 + (y * 0.25)) {
          // Bright pastel pink corner touching top + right borders (must NOT be chosen as card).
          img.data[j] = Math.min(255, Math.max(0, 178 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 136 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 172 + weave));
        } else if (y < 245) {
          // Yellow-green woven top-left mat.
          img.data[j] = Math.min(255, Math.max(0, 146 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 144 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 94 + weave));
        } else {
          img.data[j] = Math.min(255, Math.max(0, 62 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 38 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 28 + weave));
        }
      }
    }

    // Shadowed neutral gray-white horizontal ID card tilted -4° touching left edge (x=0).
    drawRotatedCard(img, 74, 266, 148, 94, -4, [132, 132, 146]);

    const crop = detectIdCardCropFromImageData(img);
    expect(crop).not.toBeNull();
    expect(crop!.cy).toBeGreaterThan(220);
    expect(crop!.cy).toBeLessThan(310);
    expect(Math.abs(crop!.cx - 74)).toBeLessThanOrEqual(8);
    expect(Math.abs(crop!.width - 148)).toBeLessThanOrEqual(12);
    expect(Math.abs(crop!.height - 94)).toBeLessThanOrEqual(10);
    const angleDeg = (crop!.angleRad * 180) / Math.PI;
    expect(Math.abs(angleDeg - -4)).toBeLessThanOrEqual(4);
  });

  it('detects a portrait two-tone pastel ID card upright on a multicolored braided mat', () => {
    const w = 253;
    const h = 560;
    const img = makeImg(w, h, [62, 38, 31]);

    // Multicolored woven mat (yellow top-left, pink top-right, dark brown/shadow behind card).
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const j = (y * w + x) * 4;
        const weave = ((x + y) % 8 < 4 ? 14 : -14);
        if (y < 210 && x > 140) {
          img.data[j] = Math.min(255, Math.max(0, 193 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 156 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 206 + weave));
        } else if (y < 215) {
          img.data[j] = Math.min(255, Math.max(0, 146 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 135 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 89 + weave));
        } else {
          img.data[j] = Math.min(255, Math.max(0, 62 + weave));
          img.data[j + 1] = Math.min(255, Math.max(0, 38 + weave));
          img.data[j + 2] = Math.min(255, Math.max(0, 31 + weave));
        }
      }
    }

    // Two-tone portrait Voter-ID-style card centered at (110, 312), 112x178 (1:1.59).
    for (let y = 223; y <= 401; y += 1) {
      for (let x = 54; x <= 166; x += 1) {
        const j = (y * w + x) * 4;
        if (y < 285) {
          img.data[j] = 126;
          img.data[j + 1] = 106;
          img.data[j + 2] = 116;
        } else if (y < 345) {
          img.data[j] = 102;
          img.data[j + 1] = 104;
          img.data[j + 2] = 116;
        } else {
          img.data[j] = 68;
          img.data[j + 1] = 106;
          img.data[j + 2] = 112;
        }
      }
    }
    // Dark inner portrait photo box (must NOT be cropped instead of full card).
    drawRotatedCard(img, 108, 300, 44, 54, 0, [24, 30, 42]);

    const autoCrop = detectIdCardCropFromImageData(img, 'auto');
    expect(autoCrop).not.toBeNull();
    expect(autoCrop!.height).toBeGreaterThan(autoCrop!.width * 1.45);
    expect(Math.abs(autoCrop!.cx - 110)).toBeLessThanOrEqual(6);
    expect(Math.abs(autoCrop!.cy - 312)).toBeLessThanOrEqual(8);
    expect(Math.abs(autoCrop!.width - 112)).toBeLessThanOrEqual(10);
    expect(Math.abs(autoCrop!.height - 178)).toBeLessThanOrEqual(12);
    expect(Math.abs((autoCrop!.angleRad * 180) / Math.PI)).toBeLessThanOrEqual(3);

    const landscapeCrop = detectIdCardCropFromImageData(img, 'landscape');
    if (landscapeCrop) {
      expect(landscapeCrop.width).toBeGreaterThan(landscapeCrop.height);
    }
  });
});

