import { describe, expect, it } from 'vitest';
import {
  OUTPUT_FORMATS,
  computeTargetDimensions,
  encodeJpegToPdf,
  encodePngDataUrlToSvg,
  encodePngToIco,
  encodeRgbaToBmp,
  encodeRgbaToTiff,
  replaceFileExtension,
} from './imageConverter';

describe('imageConverter pure encoders and helpers', () => {
  it('replaces extensions cleanly across filenames', () => {
    expect(replaceFileExtension('photo.JPG', 'webp')).toBe('photo.webp');
    expect(replaceFileExtension('scan.v2.final.png', '.pdf')).toBe('scan.v2.final.pdf');
    expect(replaceFileExtension('noext', 'bmp')).toBe('noext.bmp');
    expect(replaceFileExtension('   ', 'png')).toBe('image.png');
  });

  it('computes target dimensions for original, max_width, and exact resize modes', () => {
    expect(computeTargetDimensions(1200, 800, { mode: 'original' })).toEqual({ width: 1200, height: 800 });
    expect(computeTargetDimensions(1200, 800, { mode: 'max_width', width: 600 })).toEqual({ width: 600, height: 400 });
    // Never upscales for max_width
    expect(computeTargetDimensions(400, 300, { mode: 'max_width', width: 800 })).toEqual({ width: 400, height: 300 });
    // Exact with aspect lock fits inside bounding box
    expect(computeTargetDimensions(1000, 500, { mode: 'exact', width: 400, height: 400, keepAspect: true })).toEqual({
      width: 400,
      height: 200,
    });
    // Exact without aspect lock stretches to requested size
    expect(computeTargetDimensions(1000, 500, { mode: 'exact', width: 300, height: 300, keepAspect: false })).toEqual({
      width: 300,
      height: 300,
    });
  });

  it('encodes valid 24-bit BMP with 4-byte padded rows and bottom-up BGR ordering', () => {
    // 3×2 image (3*3=9 bytes -> padded to 12 bytes/row)
    const rgba = new Uint8ClampedArray([
      // top row: red, green, transparent (matte white)
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 0, 0,
      // bottom row: blue, black, white
      0, 0, 255, 255,
      0, 0, 0, 255,
      255, 255, 255, 255,
    ]);
    const bmp = encodeRgbaToBmp(rgba, 3, 2, '#FFFFFF');
    const view = new DataView(bmp.buffer);
    expect(String.fromCharCode(bmp[0], bmp[1])).toBe('BM');
    expect(view.getUint32(10, true)).toBe(54);
    expect(view.getUint32(2, true)).toBe(54 + 12 * 2);
    expect(view.getInt32(18, true)).toBe(3);
    expect(view.getInt32(22, true)).toBe(2);
    expect(view.getUint16(28, true)).toBe(24);
    // First stored row is bottom row: pixel 0 is blue (BGR = 255,0,0)
    expect([bmp[54], bmp[55], bmp[56]]).toEqual([255, 0, 0]);
    // Second stored row is top row: pixel 0 is red (BGR = 0,0,255), pixel 2 is matted white (255,255,255)
    expect([bmp[66], bmp[67], bmp[68]]).toEqual([0, 0, 255]);
    expect([bmp[72], bmp[73], bmp[74]]).toEqual([255, 255, 255]);
  });

  it('encodes valid little-endian Baseline TIFF for RGB and RGBA', () => {
    const opaque = new Uint8ClampedArray([
      255, 10, 20, 255,
      30, 40, 255, 255,
    ]);
    const tiffRgb = encodeRgbaToTiff(opaque, 2, 1, true);
    const viewRgb = new DataView(tiffRgb.buffer);
    expect(String.fromCharCode(tiffRgb[0], tiffRgb[1])).toBe('II');
    expect(viewRgb.getUint16(2, true)).toBe(42);
    const ifdCountRgb = viewRgb.getUint16(8, true);
    expect(ifdCountRgb).toBe(11);
    const pixelOffsetRgb = viewRgb.getUint32(8 + 2 + 5 * 12 + 8, true); // StripOffsets tag
    expect(Array.from(tiffRgb.subarray(pixelOffsetRgb, pixelOffsetRgb + 6))).toEqual([255, 10, 20, 30, 40, 255]);

    const transparent = new Uint8ClampedArray([
      12, 34, 56, 128,
      78, 90, 12, 255,
    ]);
    const tiffRgba = encodeRgbaToTiff(transparent, 2, 1, true);
    const viewRgba = new DataView(tiffRgba.buffer);
    expect(viewRgba.getUint16(8, true)).toBe(12); // includes ExtraSamples tag
    expect(tiffRgba.length).toBeGreaterThan(tiffRgb.length);
  });

  it('encodes valid Windows ICO header and PNG payload', () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ico = encodePngToIco(fakePng, 256, 128);
    const view = new DataView(ico.buffer);
    expect(view.getUint16(0, true)).toBe(0);
    expect(view.getUint16(2, true)).toBe(1);
    expect(view.getUint16(4, true)).toBe(1);
    expect(ico[6]).toBe(0); // 256 stored as 0
    expect(ico[7]).toBe(128);
    expect(view.getUint32(14, true)).toBe(fakePng.length);
    expect(view.getUint32(18, true)).toBe(22);
    expect(Array.from(ico.subarray(22))).toEqual(Array.from(fakePng));
  });

  it('wraps PNG data URI into standalone SVG', () => {
    const svg = encodePngDataUrlToSvg('data:image/png;base64,AAAA', 320, 240);
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">');
    expect(svg).toContain('href="data:image/png;base64,AAAA"');
    expect(svg).toContain('</svg>');
  });

  it('encodes valid minimal PDF 1.4 embedding a JPEG stream', () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = encodeJpegToPdf(fakeJpeg, 800, 600);
    const text = new TextDecoder('latin1').decode(pdf);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text).toContain('/Subtype /Image');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain('/Width 800 /Height 600');
    expect(text).toContain('xref\n0 6\n');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('lists all 9 target output formats', () => {
    expect(OUTPUT_FORMATS.map((f) => f.id)).toEqual([
      'jpeg',
      'png',
      'webp',
      'avif',
      'bmp',
      'tiff',
      'ico',
      'svg',
      'pdf',
    ]);
  });
});
