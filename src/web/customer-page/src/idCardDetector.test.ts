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
});
