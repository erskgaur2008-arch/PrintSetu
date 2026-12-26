import { describe, expect, it } from 'vitest';
import {
  buildStoredZip,
  cleanSignatureImageData,
  compressPdfEmbeddedJpegs,
  detectSignatureBoundsImageData,
  formatDateForStamp,
  formatFileSize,
  formatStampLines,
} from './photoFormTools';

function makeBuf(w: number, h: number, rgb: [number, number, number]): ImageData {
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

describe('photoFormTools pure client-side utilities', () => {
  it('formats sizes and name/date stamp lines accurately', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(20 * 1024)).toBe('20.0 KB');
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.50 MB');

    expect(formatDateForStamp('2026-12-26', 'dd-mm-yyyy')).toBe('26-12-2026');
    expect(formatDateForStamp('2026-12-26', 'dd/mm/yyyy')).toBe('26/12/2026');
    expect(formatDateForStamp('2026-12-26', 'dd-mmm-yyyy')).toBe('26 DEC 2026');
    expect(formatStampLines('Rahul Kumar', '2026-12-26', 'DOP:', 'dd-mm-yyyy', true)).toEqual([
      'RAHUL KUMAR',
      'DOP: 26-12-2026',
    ]);
  });

  it('detects tight signature bounds and cleans shadowed paper into crisp dark ink', () => {
    const img = makeBuf(160, 80, [205, 198, 186]); // slightly warm shadowed paper
    // Draw horizontal/diagonal dark signature stroke from x=32..118, y=28..52.
    for (let x = 32; x <= 118; x += 1) {
      const y = Math.round(40 + Math.sin(x / 8) * 10);
      for (let dy = -1; dy <= 1; dy += 1) {
        const idx = ((y + dy) * 160 + x) * 4;
        img.data[idx] = 28;
        img.data[idx + 1] = 36;
        img.data[idx + 2] = 62;
      }
    }

    const bounds = detectSignatureBoundsImageData(img, 58);
    expect(bounds.found).toBe(true);
    expect(bounds.left).toBeGreaterThanOrEqual(30);
    expect(bounds.right).toBeLessThanOrEqual(122);
    expect(bounds.top).toBeGreaterThanOrEqual(26);
    expect(bounds.bottom).toBeLessThanOrEqual(55);

    const cleaned = cleanSignatureImageData(img, {
      sensitivity: 60,
      inkMode: 'black',
      cleanPaper: true,
      transparentBackground: false,
    });
    // Paper corner whitened to pure #FFFFFF.
    expect(cleaned.data[0]).toBe(255);
    expect(cleaned.data[1]).toBe(255);
    expect(cleaned.data[2]).toBe(255);
    // Ink pixel darkened sharply.
    const inkIdx = (40 * 160 + 50) * 4;
    expect(cleaned.data[inkIdx]).toBeLessThan(80);
  });

  it('optimizes embedded DCTDecode JPEG streams in classic-xref PDFs and updates xref offsets', async () => {
    const enc = new TextEncoder();
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0x55), 0xff, 0xd9]);
    const header = enc.encode('%PDF-1.4\n');
    const obj1 = enc.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    const obj2Prefix = enc.encode(`2 0 obj\n<< /Filter /DCTDecode /Length ${fakeJpeg.length} >>\nstream\n`);
    const obj2Suffix = enc.encode('\nendstream\nendobj\n');
    const o1Off = header.length;
    const o2Off = header.length + obj1.length;
    const xrefOff = o2Off + obj2Prefix.length + fakeJpeg.length + obj2Suffix.length;
    const xref = enc.encode(
      `xref\n0 3\n0000000000 65535 f \n${String(o1Off).padStart(10, '0')} 00000 n \n${String(o2Off).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
    );

    const pdfLen = xrefOff + xref.length;
    const pdf = new Uint8Array(pdfLen);
    let p = 0;
    for (const part of [header, obj1, obj2Prefix, fakeJpeg, obj2Suffix, xref]) {
      pdf.set(part, p);
      p += part.length;
    }

    const res = await compressPdfEmbeddedJpegs(pdf, async () => {
      return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9]);
    });

    expect(res.optimized).toBe(true);
    expect(res.replacedImages).toBe(1);
    expect(res.bytes.length).toBeLessThan(pdf.length);
    const outText = new TextDecoder('latin1').decode(res.bytes);
    expect(outText).toContain('/Length 8');
    expect(outText).toContain('startxref');
  });

  it('builds a valid PKZIP STORE archive with local/central/EOCD headers', async () => {
    const zip = buildStoredZip([
      { name: 'photo1.jpg', data: new Uint8Array([1, 2, 3, 4]) },
      { name: 'photo1.jpg', data: new Uint8Array([5, 6, 7]) },
    ]);
    const buf = new Uint8Array(await zip.arrayBuffer());
    const dv = new DataView(buf.buffer);
    // Starts with PK\x03\x04 local file header signature.
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    // Contains PK\x05\x06 EOCD signature near tail.
    expect(dv.getUint32(buf.length - 22, true)).toBe(0x06054b50);
    // Total entries = 2.
    expect(dv.getUint16(buf.length - 12, true)).toBe(2);
    // Duplicate filename deduplicated.
    expect(new TextDecoder('utf-8').decode(buf)).toContain('photo1-2.jpg');
  });
});
