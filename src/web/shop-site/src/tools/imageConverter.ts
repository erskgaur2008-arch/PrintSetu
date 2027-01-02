/**
 * Pure client-side all-format Image Converter.
 * Supports reading all browser-decodable image formats (JPG/JPEG, PNG, WebP, GIF,
 * BMP, AVIF, SVG, ICO, TIFF, HEIC/HEIF best-effort) and encoding to:
 *  - JPEG (.jpg) — canvas encoder with quality & matte background
 *  - PNG  (.png) — lossless canvas encoder with alpha preservation
 *  - WebP (.webp) — canvas encoder with quality & alpha preservation
 *  - AVIF (.avif) — runtime-probed canvas encoder
 *  - BMP  (.bmp) — pure-TS 24-bit uncompressed BGR bottom-up encoder
 *  - TIFF (.tiff) — pure-TS uncompressed Baseline RGB/RGBA little-endian encoder
 *  - ICO  (.ico) — pure-TS Windows icon container embedding PNG (≤256×256)
 *  - SVG  (.svg) — vector SVG wrapper embedding lossless PNG data URI
 *  - PDF  (.pdf) — pure-TS minimal PDF 1.4 wrapping embedded JPEG XObject
 *
 * Zero external dependencies. Processing stays 100% on-device.
 */

export type OutputFormatId = 'jpeg' | 'png' | 'webp' | 'avif' | 'bmp' | 'tiff' | 'ico' | 'svg' | 'pdf';

export interface OutputFormatSpec {
  id: OutputFormatId;
  label: string;
  shortLabel: string;
  extension: string;
  mimeType: string;
  lossy: boolean;
  supportsTransparency: boolean;
  usesMatte: boolean;
  alwaysSupported: boolean;
}

export const OUTPUT_FORMATS: OutputFormatSpec[] = [
  {
    id: 'jpeg',
    label: 'JPG / JPEG (Photo)',
    shortLabel: 'JPG',
    extension: 'jpg',
    mimeType: 'image/jpeg',
    lossy: true,
    supportsTransparency: false,
    usesMatte: true,
    alwaysSupported: true,
  },
  {
    id: 'png',
    label: 'PNG (Lossless / Transparent)',
    shortLabel: 'PNG',
    extension: 'png',
    mimeType: 'image/png',
    lossy: false,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: true,
  },
  {
    id: 'webp',
    label: 'WebP (Modern Web)',
    shortLabel: 'WebP',
    extension: 'webp',
    mimeType: 'image/webp',
    lossy: true,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: true,
  },
  {
    id: 'avif',
    label: 'AVIF (High Compression)',
    shortLabel: 'AVIF',
    extension: 'avif',
    mimeType: 'image/avif',
    lossy: true,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: false,
  },
  {
    id: 'bmp',
    label: 'BMP (24-bit Bitmap)',
    shortLabel: 'BMP',
    extension: 'bmp',
    mimeType: 'image/bmp',
    lossy: false,
    supportsTransparency: false,
    usesMatte: true,
    alwaysSupported: true,
  },
  {
    id: 'tiff',
    label: 'TIFF (Print / Archive)',
    shortLabel: 'TIFF',
    extension: 'tiff',
    mimeType: 'image/tiff',
    lossy: false,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: true,
  },
  {
    id: 'ico',
    label: 'ICO (Windows Icon ≤256px)',
    shortLabel: 'ICO',
    extension: 'ico',
    mimeType: 'image/x-icon',
    lossy: false,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: true,
  },
  {
    id: 'svg',
    label: 'SVG (Vector Envelope)',
    shortLabel: 'SVG',
    extension: 'svg',
    mimeType: 'image/svg+xml',
    lossy: false,
    supportsTransparency: true,
    usesMatte: false,
    alwaysSupported: true,
  },
  {
    id: 'pdf',
    label: 'PDF (Single-Page Document)',
    shortLabel: 'PDF',
    extension: 'pdf',
    mimeType: 'application/pdf',
    lossy: true,
    supportsTransparency: false,
    usesMatte: true,
    alwaysSupported: true,
  },
];

export const ACCEPTED_IMAGE_INPUT =
  'image/*,.jpg,.jpeg,.jpe,.jfif,.png,.webp,.gif,.bmp,.dib,.avif,.svg,.ico,.tif,.tiff,.heic,.heif';

export type ResizeMode = 'original' | 'max_width' | 'exact';

export interface ResizeOptions {
  mode: ResizeMode;
  width?: number;
  height?: number;
  keepAspect?: boolean;
}

export interface ConvertOptions {
  format: OutputFormatId;
  quality: number; // 0.1 – 1.0
  matteHex: string;
  resize: ResizeOptions;
}

export interface ConvertResult {
  blob: Blob;
  outputName: string;
  mimeType: string;
  width: number;
  height: number;
  originalBytes: number;
  outputBytes: number;
}

export function getOutputFormatSpec(id: OutputFormatId): OutputFormatSpec {
  return OUTPUT_FORMATS.find((f) => f.id === id) ?? OUTPUT_FORMATS[0];
}

export function replaceFileExtension(fileName: string, newExtension: string): string {
  const cleanExt = newExtension.replace(/^\.+/, '').toLowerCase() || 'bin';
  const trimmed = fileName.trim() || 'image';
  const base = trimmed.replace(/\.[^./\\]+$/, '');
  return `${base || 'image'}.${cleanExt}`;
}

export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  resize: ResizeOptions,
): { width: number; height: number } {
  const w0 = Math.max(1, Math.round(srcWidth));
  const h0 = Math.max(1, Math.round(srcHeight));

  if (resize.mode === 'max_width') {
    const maxW = Math.max(1, Math.round(resize.width ?? w0));
    if (w0 <= maxW) return { width: w0, height: h0 };
    const scale = maxW / w0;
    return {
      width: maxW,
      height: Math.max(1, Math.round(h0 * scale)),
    };
  }

  if (resize.mode === 'exact') {
    const reqW = Math.max(1, Math.round(resize.width ?? w0));
    const reqH = Math.max(1, Math.round(resize.height ?? h0));
    if (resize.keepAspect) {
      const scale = Math.min(reqW / w0, reqH / h0);
      return {
        width: Math.max(1, Math.round(w0 * scale)),
        height: Math.max(1, Math.round(h0 * scale)),
      };
    }
    return { width: reqW, height: reqH };
  }

  return { width: w0, height: h0 };
}

/**
 * Probes which optional canvas output formats (e.g. AVIF) the current browser supports.
 */
export function detectSupportedCanvasOutputFormats(): Record<OutputFormatId, boolean> {
  const support: Record<OutputFormatId, boolean> = {
    jpeg: true,
    png: true,
    webp: true,
    avif: false,
    bmp: true,
    tiff: true,
    ico: true,
    svg: true,
    pdf: true,
  };
  if (typeof document === 'undefined') return support;

  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const ctx = probe.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 2, 2);
    }
    for (const id of ['webp', 'avif'] as const) {
      const mime = getOutputFormatSpec(id).mimeType;
      const dataUrl = probe.toDataURL(mime, 0.8);
      support[id] = dataUrl.startsWith(`data:${mime}`);
    }
  } catch {
    // Keep conservative defaults if canvas probing is unavailable.
  }

  return support;
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return [255, 255, 255];
  return [
    parseInt(expanded.slice(0, 2), 16),
    parseInt(expanded.slice(2, 4), 16),
    parseInt(expanded.slice(4, 6), 16),
  ];
}

/**
 * Pure-TS 24-bit uncompressed Windows BMP encoder (BGR bottom-up rows, 4-byte padded).
 * Transparent pixels are composited onto `matteHex`.
 */
export function encodeRgbaToBmp(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  matteHex = '#FFFFFF',
): Uint8Array {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const rowBytes = w * 3;
  const paddedRowBytes = (rowBytes + 3) & ~3;
  const pixelDataSize = paddedRowBytes * h;
  const headerSize = 14 + 40;
  const totalSize = headerSize + pixelDataSize;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  const [mr, mg, mb] = parseHexColor(matteHex);

  // BITMAPFILEHEADER (14 bytes)
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, totalSize, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, 0, true);
  view.setUint32(10, headerSize, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true); // positive = bottom-up scanlines
  view.setUint16(26, 1, true); // color planes
  view.setUint16(28, 24, true); // bits per pixel
  view.setUint32(30, 0, true); // BI_RGB (uncompressed)
  view.setUint32(34, pixelDataSize, true);
  view.setInt32(38, 2835, true); // ~72 DPI
  view.setInt32(42, 2835, true);
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  for (let y = 0; y < h; y += 1) {
    const srcRow = (h - 1 - y) * w * 4;
    const dstRow = headerSize + y * paddedRowBytes;
    for (let x = 0; x < w; x += 1) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      const a = rgba[si + 3] / 255;
      const r = Math.round(rgba[si] * a + mr * (1 - a));
      const g = Math.round(rgba[si + 1] * a + mg * (1 - a));
      const b = Math.round(rgba[si + 2] * a + mb * (1 - a));
      out[di] = b;
      out[di + 1] = g;
      out[di + 2] = r;
    }
  }

  return out;
}

/**
 * Pure-TS uncompressed Baseline TIFF encoder (little-endian, RGB or RGBA).
 */
export function encodeRgbaToTiff(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  preserveAlpha = true,
): Uint8Array {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));

  let hasTransparency = false;
  if (preserveAlpha) {
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] < 255) {
        hasTransparency = true;
        break;
      }
    }
  }

  const samplesPerPixel = hasTransparency ? 4 : 3;
  const pixelBytes = w * h * samplesPerPixel;

  const entryCount = hasTransparency ? 12 : 11;
  const ifdOffset = 8;
  const ifdSize = 2 + entryCount * 12 + 4;
  const bpsOffset = ifdOffset + ifdSize;
  const bpsSize = samplesPerPixel * 2;
  const xResOffset = bpsOffset + bpsSize;
  const yResOffset = xResOffset + 8;
  const pixelOffset = yResOffset + 8;
  const totalSize = pixelOffset + pixelBytes;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // TIFF Header: little-endian 'II', magic 42, offset to first IFD
  out[0] = 0x49; // 'I'
  out[1] = 0x49; // 'I'
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  view.setUint16(pos, entryCount, true);
  pos += 2;

  const writeTag = (tag: number, type: number, count: number, value: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, value, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, value, true);
    }
    pos += 12;
  };

  // IFD tags MUST be sorted in strictly ascending numerical order.
  writeTag(256, 4, 1, w); // ImageWidth
  writeTag(257, 4, 1, h); // ImageLength
  writeTag(258, 3, samplesPerPixel, bpsOffset); // BitsPerSample
  writeTag(259, 3, 1, 1); // Compression = None
  writeTag(262, 3, 1, 2); // PhotometricInterpretation = RGB
  writeTag(273, 4, 1, pixelOffset); // StripOffsets
  writeTag(277, 3, 1, samplesPerPixel); // SamplesPerPixel
  writeTag(278, 4, 1, h); // RowsPerStrip
  writeTag(279, 4, 1, pixelBytes); // StripByteCounts
  writeTag(282, 5, 1, xResOffset); // XResolution
  writeTag(283, 5, 1, yResOffset); // YResolution
  if (hasTransparency) {
    writeTag(338, 3, 1, 2); // ExtraSamples = Unassociated Alpha
  }

  // Next IFD offset = 0
  view.setUint32(pos, 0, true);

  // BitsPerSample values (8 per channel)
  for (let i = 0; i < samplesPerPixel; i += 1) {
    view.setUint16(bpsOffset + i * 2, 8, true);
  }

  // XResolution & YResolution rationals (72/1)
  view.setUint32(xResOffset, 72, true);
  view.setUint32(xResOffset + 4, 1, true);
  view.setUint32(yResOffset, 72, true);
  view.setUint32(yResOffset + 4, 1, true);

  if (hasTransparency) {
    out.set(rgba.subarray(0, pixelBytes), pixelOffset);
  } else {
    let di = pixelOffset;
    for (let si = 0; si < w * h * 4; si += 4) {
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      di += 3;
    }
  }

  return out;
}

/**
 * Pure-TS Windows ICO encoder wrapping a PNG payload (dimensions clamped to 1–256; 256 encoded as 0).
 */
export function encodePngToIco(pngBytes: Uint8Array, width: number, height: number): Uint8Array {
  const w = Math.max(1, Math.min(256, Math.round(width)));
  const h = Math.max(1, Math.min(256, Math.round(height)));
  const out = new Uint8Array(22 + pngBytes.length);
  const view = new DataView(out.buffer);

  // ICONDIR (6 bytes)
  view.setUint16(0, 0, true); // Reserved
  view.setUint16(2, 1, true); // Type: 1 = ICO
  view.setUint16(4, 1, true); // Image count: 1

  // ICONDIRENTRY (16 bytes)
  out[6] = w === 256 ? 0 : w;
  out[7] = h === 256 ? 0 : h;
  out[8] = 0; // Color palette count
  out[9] = 0; // Reserved
  view.setUint16(10, 1, true); // Color planes
  view.setUint16(12, 32, true); // Bits per pixel
  view.setUint32(14, pngBytes.length, true); // Image data size
  view.setUint32(18, 22, true); // Image data offset

  out.set(pngBytes, 22);
  return out;
}

/**
 * Wraps a PNG data URI inside a valid standalone SVG document.
 */
export function encodePngDataUrlToSvg(pngDataUrl: string, width: number, height: number): string {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `  <image width="${w}" height="${h}" href="${pngDataUrl}" />`,
    '</svg>',
    '',
  ].join('\n');
}

/**
 * Pure-TS minimal PDF 1.4 encoder embedding a single baseline JPEG image at natural aspect ratio.
 * Sized to fit nicely within 595 × 842 pt (A4) or scaled proportionally for landscape.
 */
export function encodeJpegToPdf(jpegBytes: Uint8Array, widthPx: number, heightPx: number): Uint8Array {
  const w = Math.max(1, Math.round(widthPx));
  const h = Math.max(1, Math.round(heightPx));

  // Scale to 72pt/in with cap at 842pt longest edge so PDF opens cleanly in viewers.
  const maxEdgePt = 842;
  const scale = Math.min(1, maxEdgePt / Math.max(w, h));
  const pageW = Math.max(72, Math.round(w * scale * 100) / 100);
  const pageH = Math.max(72, Math.round(h * scale * 100) / 100);

  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 unused
  let byteLen = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    byteLen += bytes.length;
  };
  const pushStr = (s: string) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%');
  pushBytes(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const startObj = (num: number) => {
    offsets[num] = byteLen;
    pushStr(`${num} 0 obj\n`);
  };

  // 1: Catalog
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  startObj(2);
  pushStr('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // 3: Page
  startObj(3);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
  );

  // 4: Image XObject (DCTDecode = JPEG)
  startObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
      `/Length ${jpegBytes.length} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');

  // 5: Page Content Stream
  const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
  startObj(5);
  pushStr(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);

  const xrefOffset = byteLen;
  pushStr('xref\n0 6\n');
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i <= 5; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(byteLen);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Browser could not encode output as ${mimeType}.`));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality,
    );
  });
}

function loadDecodeImage(url: string, fileName: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      const ext = fileName.split('.').pop()?.toUpperCase() || 'file';
      if (ext === 'HEIC' || ext === 'HEIF') {
        reject(new Error(`This browser cannot decode .${ext} natively. Try Safari or convert to JPG/PNG first.`));
      } else if (ext === 'TIF' || ext === 'TIFF') {
        reject(new Error(`This browser cannot decode .${ext} natively. Try PNG/JPG/WebP or Safari.`));
      } else {
        reject(new Error(`Could not decode "${fileName}" as an image.`));
      }
    };
    img.src = url;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not encode PNG data URI.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Decodes an image File in the browser and converts it to the requested output format.
 */
export async function convertImageFile(file: File, options: ConvertOptions): Promise<ConvertResult> {
  const spec = getOutputFormatSpec(options.format);
  const quality = Math.max(0.1, Math.min(1, options.quality));
  const objectUrl = URL.createObjectURL(file);

  try {
    const img = await loadDecodeImage(objectUrl, file.name);
    const srcW = Math.max(1, img.naturalWidth || img.width || 1);
    const srcH = Math.max(1, img.naturalHeight || img.height || 1);

    let { width: outW, height: outH } = computeTargetDimensions(srcW, srcH, options.resize);

    // Windows ICO frame dimensions cap at 256×256.
    if (options.format === 'ico' && (outW > 256 || outH > 256)) {
      const scale = Math.min(256 / outW, 256 / outH);
      outW = Math.max(1, Math.round(outW * scale));
      outH = Math.max(1, Math.round(outH * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');

    if (spec.usesMatte) {
      ctx.fillStyle = options.matteHex || '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
    } else {
      ctx.clearRect(0, 0, outW, outH);
    }
    ctx.drawImage(img, 0, 0, outW, outH);

    let blob: Blob;
    if (options.format === 'bmp') {
      const data = ctx.getImageData(0, 0, outW, outH).data;
      const bytes = encodeRgbaToBmp(data, outW, outH, options.matteHex);
      blob = new Blob([bytes.buffer as ArrayBuffer], { type: spec.mimeType });
    } else if (options.format === 'tiff') {
      const data = ctx.getImageData(0, 0, outW, outH).data;
      const bytes = encodeRgbaToTiff(data, outW, outH, true);
      blob = new Blob([bytes.buffer as ArrayBuffer], { type: spec.mimeType });
    } else if (options.format === 'ico') {
      const pngBlob = await canvasToBlob(canvas, 'image/png');
      const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
      const bytes = encodePngToIco(pngBytes, outW, outH);
      blob = new Blob([bytes.buffer as ArrayBuffer], { type: spec.mimeType });
    } else if (options.format === 'svg') {
      const pngBlob = await canvasToBlob(canvas, 'image/png');
      const dataUrl = await blobToDataUrl(pngBlob);
      const svgText = encodePngDataUrlToSvg(dataUrl, outW, outH);
      blob = new Blob([svgText], { type: spec.mimeType });
    } else if (options.format === 'pdf') {
      const jpgBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
      const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
      const bytes = encodeJpegToPdf(jpgBytes, outW, outH);
      blob = new Blob([bytes.buffer as ArrayBuffer], { type: spec.mimeType });
    } else {
      const encoded = await canvasToBlob(canvas, spec.mimeType, spec.lossy ? quality : undefined);
      if (encoded.type && spec.mimeType !== 'image/png' && encoded.type !== spec.mimeType) {
        throw new Error(`${spec.shortLabel} encoding is not supported in this browser. Choose another format.`);
      }
      blob = encoded;
    }

    return {
      blob,
      outputName: replaceFileExtension(file.name, spec.extension),
      mimeType: spec.mimeType,
      width: outW,
      height: outH,
      originalBytes: file.size,
      outputBytes: blob.size,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
