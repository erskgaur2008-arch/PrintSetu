import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_ADJUSTMENTS,
  applyImageAdjustmentsImageData,
  detectDocumentQuadFromImageData,
  enhanceDocumentImageData,
  removePassportBackgroundImageData,
  warpPerspectiveImageData,
} from './imageProcessing';

function createBuffer(
  width: number,
  height: number,
  fill: [number, number, number] = [255, 255, 255],
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4;
    data[idx] = fill[0];
    data[idx + 1] = fill[1];
    data[idx + 2] = fill[2];
    data[idx + 3] = 255;
  }
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

function fillRect(
  img: ImageData,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number],
): void {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * img.width + x) * 4;
      img.data[idx] = color[0];
      img.data[idx + 1] = color[1];
      img.data[idx + 2] = color[2];
      img.data[idx + 3] = 255;
    }
  }
}

describe('imageProcessing pure client-side algorithms', () => {
  it('removes plain border-connected background and replaces with target colour while keeping subject', () => {
    const img = createBuffer(80, 100, [210, 215, 220]); // light wall
    // Center dark portrait subject.
    fillRect(img, 24, 24, 56, 98, [60, 45, 40]);

    const res = removePassportBackgroundImageData(img, {
      tolerance: 38,
      backgroundHex: '#1D4ED8',
      feather: false,
    });

    // Corner pixel replaced with blue (#1D4ED8 -> 29, 78, 216).
    expect(res.imageData.data[0]).toBe(29);
    expect(res.imageData.data[1]).toBe(78);
    expect(res.imageData.data[2]).toBe(216);

    // Center subject pixel preserved.
    const centerIdx = (50 * 80 + 40) * 4;
    expect(res.imageData.data[centerIdx]).toBe(60);
    expect(res.imageData.data[centerIdx + 1]).toBe(45);
    expect(res.imageData.data[centerIdx + 2]).toBe(40);
    expect(res.removedRatio).toBeGreaterThan(0.5);
  });

  it('detects white document edges on a dark desk and warps to flat rectangle', () => {
    const img = createBuffer(160, 120, [40, 35, 30]); // dark wood desk
    fillRect(img, 26, 20, 134, 100, [245, 245, 240]); // white document sheet

    const detection = detectDocumentQuadFromImageData(img);
    expect(detection.found).toBe(true);
    expect(detection.quad).not.toBeNull();
    expect(Math.abs(detection.quad!.topLeft.x - 26)).toBeLessThanOrEqual(3);
    expect(Math.abs(detection.quad!.topLeft.y - 20)).toBeLessThanOrEqual(3);
    expect(Math.abs(detection.quad!.bottomRight.x - 133)).toBeLessThanOrEqual(3);
    expect(Math.abs(detection.quad!.bottomRight.y - 99)).toBeLessThanOrEqual(3);

    const warped = warpPerspectiveImageData(img, detection.quad!, 200);
    expect(warped.width).toBeGreaterThan(80);
    expect(warped.height).toBeGreaterThan(60);
    // Center of warped document is clean white.
    const midIdx = (Math.floor(warped.height / 2) * warped.width + Math.floor(warped.width / 2)) * 4;
    expect(warped.data[midIdx]).toBeGreaterThan(230);
  });

  it('honestly returns found=false when image has uniform colour with no document edge', () => {
    const flat = createBuffer(100, 100, [200, 200, 200]);
    const detection = detectDocumentQuadFromImageData(flat);
    expect(detection.found).toBe(false);
    expect(detection.quad).toBeNull();
  });

  it('enhances shadowed paper into crisp black-and-white scan output', () => {
    const img = createBuffer(100, 80, [160, 155, 145]); // shadowed gray paper
    fillRect(img, 30, 30, 70, 42, [35, 35, 35]); // dark text bar

    const enhanced = enhanceDocumentImageData(img, 'bw_scan');
    // Background becomes pure white.
    expect(enhanced.data[0]).toBe(255);
    expect(enhanced.data[1]).toBe(255);
    expect(enhanced.data[2]).toBe(255);

    // Dark ink remains dark.
    const inkIdx = (36 * 100 + 50) * 4;
    expect(enhanced.data[inkIdx]).toBeLessThan(60);
  });

  it('composites AI person probability mask onto solid background colour cleanly', async () => {
    const { compositePersonMask } = await import('./bgRemoval');
    const img = createBuffer(20, 20, [90, 140, 100]); // green wall
    fillRect(img, 6, 6, 14, 14, [200, 160, 130]); // person face

    const prob = new Float32Array(20 * 20);
    for (let y = 6; y < 14; y += 1) {
      for (let x = 6; x < 14; x += 1) {
        prob[y * 20 + x] = 0.98;
      }
    }

    const res = compositePersonMask(img, prob, 20, 20, '#FFFFFF', 0.5, 0.12);
    // Corner replaced with pure white.
    expect(res.imageData.data[0]).toBe(255);
    expect(res.imageData.data[1]).toBe(255);
    expect(res.imageData.data[2]).toBe(255);
    // Center person pixel preserved.
    const centerIdx = (10 * 20 + 10) * 4;
    expect(res.imageData.data[centerIdx]).toBe(200);
    expect(res.imageData.data[centerIdx + 1]).toBe(160);
    expect(res.imageData.data[centerIdx + 2]).toBe(130);
    expect(res.removedRatio).toBeGreaterThan(0.7);
  });

  it('applies manual brightness, contrast, and unsharp-mask sharpening deterministically', () => {
    const img = createBuffer(16, 16, [100, 100, 100]);
    fillRect(img, 6, 6, 10, 10, [140, 140, 140]);

    // Zero settings return exact original image.
    const unchanged = applyImageAdjustmentsImageData(img, DEFAULT_IMAGE_ADJUSTMENTS);
    expect(unchanged).toBe(img);

    // Positive brightness lifts dark/mid values.
    const brighter = applyImageAdjustmentsImageData(img, { brightness: 30, contrast: 0, sharpness: 0 });
    expect(brighter.data[0]).toBeGreaterThan(150);

    // Positive contrast spreads dark & light tones further apart.
    const contrasted = applyImageAdjustmentsImageData(img, { brightness: 0, contrast: 40, sharpness: 0 });
    const bgVal = contrasted.data[0];
    const fgVal = contrasted.data[(8 * 16 + 8) * 4];
    expect(fgVal - bgVal).toBeGreaterThan(40);

    // Positive sharpness amplifies edge step between adjacent background and foreground pixels.
    const sharp = applyImageAdjustmentsImageData(img, { brightness: 0, contrast: 0, sharpness: 80 });
    const edgeOut = sharp.data[(8 * 16 + 5) * 4]; // background pixel next to bright edge
    const edgeIn = sharp.data[(8 * 16 + 6) * 4]; // foreground pixel right at bright edge
    expect(edgeOut).toBeLessThan(100);
    expect(edgeIn).toBeGreaterThan(140);
  });
});
