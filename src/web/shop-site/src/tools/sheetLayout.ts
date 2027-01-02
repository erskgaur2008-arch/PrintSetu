/**
 * Deterministic 300-DPI layout calculators & canvas sheet renderers for
 * Passport Size Photos and ID Card Front + Back on A4.
 *
 * Matches PrintSetu.Core.PassportAndIdLayoutEngine millimeter-for-millimeter.
 * Pure client-side processing — zero external cloud dependency.
 */

export interface PassportPhotoPreset {
  code: string;
  label: string;
  widthMm: number;
  heightMm: number;
  defaultBackgroundHex: string;
  disclaimer: string;
}

export interface PhotoPlacementPx {
  index: number;
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
}

export interface PassportSheetLayout {
  presetCode: string;
  sheetSize: string;
  dpi: number;
  sheetWidthPx: number;
  sheetHeightPx: number;
  columns: number;
  rows: number;
  maxPhotoCount: number;
  photoCount: number;
  placements: PhotoPlacementPx[];
  disclaimer: string;
}

export interface IdCardSheetLayout {
  dpi: number;
  sheetWidthPx: number;
  sheetHeightPx: number;
  frontBox: PhotoPlacementPx;
  backBox: PhotoPlacementPx;
}

export type SheetSizeId = '4x6' | '5x7' | '6x8' | '8x10' | 'A4' | 'A3';

export const SHEET_ORDER: SheetSizeId[] = ['4x6', '5x7', '6x8', '8x10', 'A4', 'A3'];

export interface SheetSpec {
  id: SheetSizeId;
  label: string;
  widthMm: number;
  heightMm: number;
  marginMm: number;
  gapMm: number;
}

export interface PhotoFraming {
  zoom: number; // 1.0 – 3.0
  offsetX: number; // -1.0 – 1.0
  offsetY: number; // -1.0 – 1.0
  rotationDeg: 0 | 90 | 180 | 270;
}

export const ACCEPTANCE_DISCLAIMER =
  'Verify dimensions, background colour, and head framing against current official guidelines before submission. PrintMantra cannot guarantee official acceptance.';

export const BUILT_IN_PHOTO_PRESETS: PassportPhotoPreset[] = [
  {
    code: 'in_domestic_35x45',
    label: 'India Passport / Visa (35 × 45 mm)',
    widthMm: 35.0,
    heightMm: 45.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_oci_51x51',
    label: 'India Overseas / OCI (51 × 51 mm / 2 × 2 in)',
    widthMm: 51.0,
    heightMm: 51.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'custom_blue_35x45',
    label: 'Standard ID — Blue Background (35 × 45 mm)',
    widthMm: 35.0,
    heightMm: 45.0,
    defaultBackgroundHex: '#1D4ED8',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_stamp_20x25',
    label: 'Stamp Size (20 × 25 mm)',
    widthMm: 20.0,
    heightMm: 25.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_stamp_25x30',
    label: 'Large Stamp Size (25 × 30 mm)',
    widthMm: 25.0,
    heightMm: 30.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_pan_25x35',
    label: 'PAN Card / Form (25 × 35 mm)',
    widthMm: 25.0,
    heightMm: 35.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_exam_30x40',
    label: 'Exam / Admit Card (30 × 40 mm)',
    widthMm: 30.0,
    heightMm: 40.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_dl_35x40',
    label: 'Driving Licence / Voter ID (35 × 40 mm)',
    widthMm: 35.0,
    heightMm: 40.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_joint_45x35',
    label: 'Joint / Couple Photo (45 × 35 mm)',
    widthMm: 45.0,
    heightMm: 35.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'in_joint_50x35',
    label: 'Joint Large Photo (50 × 35 mm)',
    widthMm: 50.0,
    heightMm: 35.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'photo_wallet_64x89',
    label: 'Wallet Size (2.5 × 3.5 in / 63.5 × 88.9 mm)',
    widthMm: 63.5,
    heightMm: 88.9,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'photo_4r_102x152',
    label: '4R Postcard (4 × 6 in / 101.6 × 152.4 mm)',
    widthMm: 101.6,
    heightMm: 152.4,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'photo_5r_127x178',
    label: '5R Portrait (5 × 7 in / 127 × 177.8 mm)',
    widthMm: 127.0,
    heightMm: 177.8,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'photo_6r_152x203',
    label: '6R Frame (6 × 8 in / 152.4 × 203.2 mm)',
    widthMm: 152.4,
    heightMm: 203.2,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
  {
    code: 'photo_8r_203x254',
    label: '8R Wall Frame (8 × 10 in / 203.2 × 254 mm)',
    widthMm: 203.2,
    heightMm: 254.0,
    defaultBackgroundHex: '#FFFFFF',
    disclaimer: ACCEPTANCE_DISCLAIMER,
  },
];

export const SHEET_SPECS: Record<SheetSizeId, SheetSpec> = {
  '4x6': {
    id: '4x6',
    label: '4 × 6 in Photo Sheet',
    widthMm: 101.6,
    heightMm: 152.4,
    marginMm: 4.0,
    gapMm: 3.0,
  },
  '5x7': {
    id: '5x7',
    label: '5 × 7 in Photo Sheet',
    widthMm: 127.0,
    heightMm: 177.8,
    marginMm: 4.0,
    gapMm: 3.0,
  },
  '6x8': {
    id: '6x8',
    label: '6 × 8 in Photo Sheet',
    widthMm: 152.4,
    heightMm: 203.2,
    marginMm: 5.0,
    gapMm: 3.5,
  },
  '8x10': {
    id: '8x10',
    label: '8 × 10 in Photo Sheet',
    widthMm: 203.2,
    heightMm: 254.0,
    marginMm: 6.0,
    gapMm: 4.0,
  },
  A4: {
    id: 'A4',
    label: 'A4 Sheet (210 × 297 mm)',
    widthMm: 210.0,
    heightMm: 297.0,
    marginMm: 8.0,
    gapMm: 4.0,
  },
  A3: {
    id: 'A3',
    label: 'A3 Sheet (297 × 420 mm)',
    widthMm: 297.0,
    heightMm: 420.0,
    marginMm: 8.0,
    gapMm: 4.0,
  },
};

const MM_PER_INCH = 25.4;

export function mmToPx(mm: number, dpi = 300): number {
  return Math.max(1, Math.round((mm / MM_PER_INCH) * dpi));
}

export function computePassportSheet(
  preset: PassportPhotoPreset,
  sheet: SheetSpec,
  dpi = 300,
  requestedCopies?: number,
): PassportSheetLayout {
  const sheetWidthPx = mmToPx(sheet.widthMm, dpi);
  const sheetHeightPx = mmToPx(sheet.heightMm, dpi);
  const photoWPx = mmToPx(preset.widthMm, dpi);
  const photoHPx = mmToPx(preset.heightMm, dpi);
  const marginPx = mmToPx(sheet.marginMm, dpi);
  const gapPx = mmToPx(sheet.gapMm, dpi);

  const usableW = Math.max(0, sheetWidthPx - 2 * marginPx);
  const usableH = Math.max(0, sheetHeightPx - 2 * marginPx);

  let cols = usableW >= photoWPx ? Math.floor((usableW + gapPx) / (photoWPx + gapPx)) : 0;
  let rows = usableH >= photoHPx ? Math.floor((usableH + gapPx) / (photoHPx + gapPx)) : 0;

  // Support exact / borderless full-sheet prints (e.g. 4R on 4×6, 5R on 5×7, 8R on 8×10).
  const borderlessSingle = (cols === 0 || rows === 0) && photoWPx <= sheetWidthPx && photoHPx <= sheetHeightPx;
  if (borderlessSingle) {
    cols = 1;
    rows = 1;
  }

  const maxPhotoCount = cols * rows;
  const photoCount =
    requestedCopies !== undefined
      ? Math.max(0, Math.min(maxPhotoCount, Math.floor(requestedCopies)))
      : maxPhotoCount;

  // Center the grid neatly on the sheet for clean printing & cutting.
  const gridW = cols > 0 ? cols * photoWPx + (cols - 1) * gapPx : 0;
  const gridH = rows > 0 ? rows * photoHPx + (rows - 1) * gapPx : 0;
  const startX = borderlessSingle
    ? Math.max(0, Math.floor((sheetWidthPx - photoWPx) / 2))
    : Math.max(marginPx, Math.floor((sheetWidthPx - gridW) / 2));
  const startY = borderlessSingle
    ? Math.max(0, Math.floor((sheetHeightPx - photoHPx) / 2))
    : Math.max(marginPx, Math.floor((sheetHeightPx - gridH) / 2));

  const placements: PhotoPlacementPx[] = [];
  for (let i = 0; i < photoCount; i += 1) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    placements.push({
      index: i + 1,
      xPx: startX + c * (photoWPx + gapPx),
      yPx: startY + r * (photoHPx + gapPx),
      widthPx: photoWPx,
      heightPx: photoHPx,
    });
  }

  return {
    presetCode: preset.code,
    sheetSize: sheet.id,
    dpi,
    sheetWidthPx,
    sheetHeightPx,
    columns: cols,
    rows,
    maxPhotoCount,
    photoCount,
    placements,
    disclaimer: preset.disclaimer,
  };
}

export function computeIdFrontBackA4(
  cardWidthMm = 85.6,
  cardHeightMm = 54.0,
  gapMm = 16.0,
  dpi = 300,
  verticalAlign: 'top' | 'center' = 'top',
  topMarginMm = 12.0,
): IdCardSheetLayout {
  const sheetWidthPx = mmToPx(210.0, dpi);
  const sheetHeightPx = mmToPx(297.0, dpi);
  const cardW = mmToPx(cardWidthMm, dpi);
  const cardH = mmToPx(cardHeightMm, dpi);
  const gap = mmToPx(gapMm, dpi);

  // Portrait cards sit side-by-side centered horizontally to save half the A4 sheet.
  if (cardHeightMm > cardWidthMm) {
    const totalBlockW = 2 * cardW + gap;
    const startX = Math.max(0, Math.floor((sheetWidthPx - totalBlockW) / 2));
    const startY =
      verticalAlign === 'top'
        ? mmToPx(topMarginMm, dpi)
        : Math.max(0, Math.floor((sheetHeightPx - cardH) / 2));

    return {
      dpi,
      sheetWidthPx,
      sheetHeightPx,
      frontBox: { index: 1, xPx: startX, yPx: startY, widthPx: cardW, heightPx: cardH },
      backBox: { index: 2, xPx: startX + cardW + gap, yPx: startY, widthPx: cardW, heightPx: cardH },
    };
  }

  const x = Math.floor((sheetWidthPx - cardW) / 2);
  const totalBlockH = 2 * cardH + gap;
  const startY =
    verticalAlign === 'top'
      ? mmToPx(topMarginMm, dpi)
      : Math.max(0, Math.floor((sheetHeightPx - totalBlockH) / 2));

  return {
    dpi,
    sheetWidthPx,
    sheetHeightPx,
    frontBox: { index: 1, xPx: x, yPx: startY, widthPx: cardW, heightPx: cardH },
    backBox: { index: 2, xPx: x, yPx: startY + cardH + gap, widthPx: cardW, heightPx: cardH },
  };
}

export interface DrawRect {
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
}

/**
 * Computes image placement inside a target box for cover-crop (passport) or contain-fit (ID cards).
 */
export function computeImageDrawRect(
  sourceWidth: number,
  sourceHeight: number,
  boxWidth: number,
  boxHeight: number,
  mode: 'cover' | 'contain',
  framing: Pick<PhotoFraming, 'zoom' | 'offsetX' | 'offsetY'>,
): DrawRect {
  const zoom = Math.max(1, Math.min(3, framing.zoom));
  const baseScale =
    mode === 'cover'
      ? Math.max(boxWidth / sourceWidth, boxHeight / sourceHeight)
      : Math.min(boxWidth / sourceWidth, boxHeight / sourceHeight);

  const drawW = sourceWidth * baseScale * zoom;
  const drawH = sourceHeight * baseScale * zoom;

  const extraX = (drawW - boxWidth) / 2;
  const extraY = (drawH - boxHeight) / 2;

  const clampedX = Math.max(-1, Math.min(1, framing.offsetX));
  const clampedY = Math.max(-1, Math.min(1, framing.offsetY));

  const drawX = (boxWidth - drawW) / 2 - clampedX * extraX;
  const drawY = (boxHeight - drawH) / 2 - clampedY * extraY;

  return { drawX, drawY, drawW, drawH };
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode selected image file.'));
    img.src = src;
  });
}

export type DrawableImage = HTMLImageElement | HTMLCanvasElement;

function getDrawableSize(img: DrawableImage): { width: number; height: number } {
  if (img instanceof HTMLCanvasElement) {
    return { width: img.width, height: img.height };
  }
  return { width: img.naturalWidth, height: img.naturalHeight };
}

function drawTransformedImageInBox(
  ctx: CanvasRenderingContext2D,
  img: DrawableImage,
  box: PhotoPlacementPx,
  mode: 'cover' | 'contain',
  framing: PhotoFraming,
  backgroundHex: string,
  grayscale: boolean,
): void {
  const isQuarterTurn = framing.rotationDeg === 90 || framing.rotationDeg === 270;
  const { width: srcW, height: srcH } = getDrawableSize(img);
  const effW = isQuarterTurn ? srcH : srcW;
  const effH = isQuarterTurn ? srcW : srcH;

  const rect = computeImageDrawRect(effW, effH, box.widthPx, box.heightPx, mode, framing);

  ctx.save();
  ctx.beginPath();
  ctx.rect(box.xPx, box.yPx, box.widthPx, box.heightPx);
  ctx.clip();

  ctx.fillStyle = backgroundHex;
  ctx.fillRect(box.xPx, box.yPx, box.widthPx, box.heightPx);

  if (grayscale) {
    ctx.filter = 'grayscale(100%) contrast(1.22) brightness(1.04)';
  }

  const centerX = box.xPx + rect.drawX + rect.drawW / 2;
  const centerY = box.yPx + rect.drawY + rect.drawH / 2;
  ctx.translate(centerX, centerY);
  ctx.rotate((framing.rotationDeg * Math.PI) / 180);

  const imgDrawW = isQuarterTurn ? rect.drawH : rect.drawW;
  const imgDrawH = isQuarterTurn ? rect.drawW : rect.drawH;
  ctx.drawImage(img, -imgDrawW / 2, -imgDrawH / 2, imgDrawW, imgDrawH);

  ctx.restore();
}

export interface PassportSheetItem {
  img: DrawableImage;
  framing: PhotoFraming;
  backgroundHex: string;
}

/**
 * Splits requested copies of multiple distinct photos across one or more sheets
 * of capacity `maxPerSheet`, preserving photo order.
 */
export function paginateMultiPhotoSlots(
  items: Array<{ id: string; copies: number }>,
  maxPerSheet: number,
): string[][] {
  const cap = Math.max(1, Math.floor(maxPerSheet));
  const flat: string[] = [];
  for (const item of items) {
    const count = Math.max(0, Math.floor(item.copies));
    for (let i = 0; i < count; i += 1) {
      flat.push(item.id);
    }
  }
  if (flat.length === 0) return [];
  const sheets: string[][] = [];
  for (let i = 0; i < flat.length; i += cap) {
    sheets.push(flat.slice(i, i + cap));
  }
  return sheets;
}

export function drawPassportSheet(
  canvas: HTMLCanvasElement,
  layout: PassportSheetLayout,
  img: DrawableImage,
  framing: PhotoFraming,
  backgroundHex: string,
  showCutGuides: boolean,
  scaleFactor = 1,
): void {
  const slots: PassportSheetItem[] = layout.placements.map(() => ({ img, framing, backgroundHex }));
  drawPassportSheetItems(canvas, layout, slots, showCutGuides, scaleFactor);
}

export function drawPassportSheetItems(
  canvas: HTMLCanvasElement,
  layout: PassportSheetLayout,
  slots: PassportSheetItem[],
  showCutGuides: boolean,
  scaleFactor = 1,
): void {
  canvas.width = Math.max(1, Math.round(layout.sheetWidthPx * scaleFactor));
  canvas.height = Math.max(1, Math.round(layout.sheetHeightPx * scaleFactor));

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(scaleFactor, scaleFactor);

  // Pure white sheet background.
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, layout.sheetWidthPx, layout.sheetHeightPx);

  const count = Math.min(layout.placements.length, slots.length);
  for (let i = 0; i < count; i += 1) {
    const box = layout.placements[i];
    const item = slots[i];
    drawTransformedImageInBox(ctx, item.img, box, 'cover', item.framing, item.backgroundHex, false);

    if (showCutGuides) {
      ctx.save();
      ctx.strokeStyle = '#9CA3AF';
      ctx.lineWidth = Math.max(1, Math.round(layout.dpi / 150));
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(box.xPx, box.yPx, box.widthPx, box.heightPx);
      ctx.restore();
    }
  }

  ctx.restore();
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function drawIdCardSheet(
  canvas: HTMLCanvasElement,
  layout: IdCardSheetLayout,
  frontImg: DrawableImage | null,
  backImg: DrawableImage | null,
  frontFraming: PhotoFraming,
  backFraming: PhotoFraming,
  grayscale: boolean,
  showCardBorder: boolean,
  scaleFactor = 1,
  cardFitMode: 'cover' | 'contain' = 'cover',
): void {
  canvas.width = Math.max(1, Math.round(layout.sheetWidthPx * scaleFactor));
  canvas.height = Math.max(1, Math.round(layout.sheetHeightPx * scaleFactor));

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(scaleFactor, scaleFactor);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, layout.sheetWidthPx, layout.sheetHeightPx);

  const cornerRadius = Math.round((3.0 / 25.4) * layout.dpi);

  const wMm = ((layout.frontBox.widthPx / layout.dpi) * 25.4).toFixed(1).replace(/\.0$/, '');
  const hMm = ((layout.frontBox.heightPx / layout.dpi) * 25.4).toFixed(1).replace(/\.0$/, '');
  const isPortraitSlot = layout.frontBox.heightPx > layout.frontBox.widthPx;
  const sizeLabel = `${wMm} × ${hMm} mm`;

  const drawSlot = (box: PhotoPlacementPx, img: DrawableImage | null, framing: PhotoFraming, sideLabel: string) => {
    ctx.save();
    traceRoundedRect(ctx, box.xPx, box.yPx, box.widthPx, box.heightPx, cornerRadius);
    ctx.clip();

    if (img) {
      drawTransformedImageInBox(ctx, img, box, cardFitMode, framing, '#FFFFFF', grayscale);
    } else {
      ctx.fillStyle = '#F9F8F4';
      ctx.fillRect(box.xPx, box.yPx, box.widthPx, box.heightPx);
      ctx.fillStyle = '#7A808A';
      ctx.font = `600 ${Math.round(layout.dpi * (isPortraitSlot ? 0.1 : 0.14))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (isPortraitSlot) {
        const cx = box.xPx + box.widthPx / 2;
        const cy = box.yPx + box.heightPx / 2;
        const lineStep = Math.round(layout.dpi * 0.15);
        ctx.fillText(sideLabel, cx, cy - lineStep / 2);
        ctx.fillText(`(${sizeLabel})`, cx, cy + lineStep / 2);
      } else {
        ctx.fillText(`${sideLabel} (${sizeLabel})`, box.xPx + box.widthPx / 2, box.yPx + box.heightPx / 2);
      }
    }
    ctx.restore();

    if (showCardBorder || !img) {
      ctx.save();
      ctx.strokeStyle = img ? '#9CA3AF' : '#C9C5B9';
      ctx.lineWidth = Math.max(1, Math.round(layout.dpi / 120));
      if (!img) {
        ctx.setLineDash([16, 12]);
      }
      traceRoundedRect(ctx, box.xPx, box.yPx, box.widthPx, box.heightPx, cornerRadius);
      ctx.stroke();
      ctx.restore();
    }
  };

  drawSlot(layout.frontBox, frontImg, frontFraming, 'FRONT SIDE');
  drawSlot(layout.backBox, backImg, backFraming, 'BACK SIDE');

  ctx.restore();
}

export function canvasToPngFile(canvas: HTMLCanvasElement, fileName: string): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not generate printable PNG sheet.'));
          return;
        }
        resolve(new File([blob], fileName, { type: 'image/png' }));
      },
      'image/png',
    );
  });
}
