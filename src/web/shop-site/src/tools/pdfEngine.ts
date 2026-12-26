/**
 * Pure client-side PDF toolkit powered by pdf-lib (MIT — zero AGPL, zero cloud uploads):
 *  - Inspect PDF page count & dimensions
 *  - Reorder, rotate, delete, extract, merge, and stamp/watermark pages
 *  - Combine scanned/enhanced PNG or JPEG pages into a crisp multi-page A4 PDF
 *  - Generate a clean vector A4 Resume PDF directly from structured resume data
 */

import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export interface PdfPageEdit {
  sourceIndex: number; // 0-based index in the source PDF
  rotationDeg: number; // cumulative delta: 0, 90, 180, 270
}

export interface PdfWatermarkOptions {
  text: string;
  opacity: number; // 0.08 – 0.6
  fontSize: number; // 18 – 72
  position: 'diagonal' | 'top' | 'bottom';
  colorHex: string;
}

export interface ScanPageInput {
  bytes: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
}

export interface ResumeExperience {
  role: string;
  company: string;
  period: string;
  highlights: string;
}

export interface ResumeEducation {
  degree: string;
  institution: string;
  year: string;
  details: string;
}

export interface ResumeData {
  fullName: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  links: string;
  summary: string;
  skills: string;
  languages: string;
  template: 'classic' | 'modern_teal';
  experience: ResumeExperience[];
  education: ResumeEducation[];
}

function hexToRgbUnit(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [0.4, 0.4, 0.4];
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

export function parseExtractRange(input: string, pageCount: number): number[] {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed === 'all') {
    return Array.from({ length: pageCount }, (_, i) => i);
  }
  const indices: number[] = [];
  const seen = new Set<number>();
  for (const part of trimmed.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    if (seg.includes('-')) {
      const [aStr, bStr] = seg.split('-').map((s) => s.trim());
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
      const start = Math.max(1, Math.min(a, b));
      const end = Math.min(pageCount, Math.max(a, b));
      for (let p = start; p <= end; p += 1) {
        if (!seen.has(p - 1)) {
          seen.add(p - 1);
          indices.push(p - 1);
        }
      }
    } else {
      const p = Number(seg);
      if (Number.isInteger(p) && p >= 1 && p <= pageCount && !seen.has(p - 1)) {
        seen.add(p - 1);
        indices.push(p - 1);
      }
    }
  }
  return indices;
}

export async function inspectPdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  return doc.getPageCount();
}

export async function buildEditedPdf(
  sourceBytesList: Uint8Array[],
  pagePlan: Array<{ docIndex: number; sourceIndex: number; rotationDeg: number }>,
  watermark?: PdfWatermarkOptions | null,
): Promise<Uint8Array> {
  const loadedDocs = await Promise.all(
    sourceBytesList.map((bytes) => PDFDocument.load(bytes, { ignoreEncryption: false })),
  );

  const output = await PDFDocument.create();
  for (const item of pagePlan) {
    const srcDoc = loadedDocs[item.docIndex];
    if (!srcDoc || item.sourceIndex < 0 || item.sourceIndex >= srcDoc.getPageCount()) continue;
    const [copied] = await output.copyPages(srcDoc, [item.sourceIndex]);
    const currentRot = copied.getRotation().angle;
    const nextRot = ((currentRot + item.rotationDeg) % 360 + 360) % 360;
    copied.setRotation(degrees(nextRot));
    output.addPage(copied);
  }

  if (watermark && watermark.text.trim()) {
    const font = await output.embedFont(StandardFonts.HelveticaBold);
    const [r, g, b] = hexToRgbUnit(watermark.colorHex);
    const label = watermark.text.trim();
    const opacity = Math.max(0.05, Math.min(0.85, watermark.opacity));
    const size = Math.max(10, Math.min(84, watermark.fontSize));

    for (const page of output.getPages()) {
      const { width, height } = page.getSize();
      const textWidth = font.widthOfTextAtSize(label, size);
      if (watermark.position === 'diagonal') {
        page.drawText(label, {
          x: width / 2 - textWidth * 0.35,
          y: height / 2 - textWidth * 0.25,
          size,
          font,
          color: rgb(r, g, b),
          opacity,
          rotate: degrees(40),
        });
      } else if (watermark.position === 'top') {
        page.drawText(label, {
          x: Math.max(16, (width - textWidth) / 2),
          y: height - size - 18,
          size,
          font,
          color: rgb(r, g, b),
          opacity,
        });
      } else {
        page.drawText(label, {
          x: Math.max(16, (width - textWidth) / 2),
          y: 18,
          size,
          font,
          color: rgb(r, g, b),
          opacity,
        });
      }
    }
  }

  return output.save();
}

/**
 * Combines scanned/enhanced images into a clean A4 multi-page PDF (595.28 × 841.89 pt).
 */
export async function buildScanPdfFromImages(
  pages: ScanPageInput[],
  marginPt = 20,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const A4_W = 595.28;
  const A4_H = 841.89;

  for (const item of pages) {
    const img =
      item.mimeType === 'image/png' ? await doc.embedPng(item.bytes) : await doc.embedJpg(item.bytes);

    const page = doc.addPage([A4_W, A4_H]);
    const availW = A4_W - marginPt * 2;
    const availH = A4_H - marginPt * 2;
    const scale = Math.min(availW / img.width, availH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;

    page.drawImage(img, {
      x: (A4_W - drawW) / 2,
      y: (A4_H - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  return doc.save();
}

function sanitizePdfText(text: string): string {
  // Standard PDF Helvetica supports WinAnsi; replace unsupported symbols cleanly so pdf-lib never throws.
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ');
}

function wrapTextLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  size: number,
  maxWidth: number,
): string[] {
  const clean = sanitizePdfText(text).replace(/\r/g, '');
  const paragraphs = clean.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }

  return lines;
}

/**
 * Generates a crisp, ATS-friendly vector A4 PDF resume directly in the browser.
 */
export async function buildResumePdf(resume: ResumeData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const A4_W = 595.28;
  const A4_H = 841.89;
  const marginX = 44;
  const contentW = A4_W - marginX * 2;
  const bottomLimit = 46;

  const isTeal = resume.template === 'modern_teal';
  const accentColor = isTeal ? rgb(0.059, 0.361, 0.322) : rgb(0.11, 0.13, 0.16);
  const ink = rgb(0.09, 0.1, 0.11);
  const muted = rgb(0.34, 0.36, 0.39);
  const ruleColor = isTeal ? rgb(0.76, 0.86, 0.84) : rgb(0.82, 0.82, 0.8);

  let page = doc.addPage([A4_W, A4_H]);
  let y = A4_H - 48;

  const ensureSpace = (needed: number) => {
    if (y - needed < bottomLimit) {
      page = doc.addPage([A4_W, A4_H]);
      y = A4_H - 48;
    }
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(34);
    y -= 10;
    page.drawText(title.toUpperCase(), {
      x: marginX,
      y,
      size: 10.5,
      font: bold,
      color: accentColor,
    });
    y -= 5;
    page.drawLine({
      start: { x: marginX, y },
      end: { x: A4_W - marginX, y },
      thickness: isTeal ? 1.5 : 0.8,
      color: isTeal ? accentColor : ruleColor,
    });
    y -= 13;
  };

  // Header band
  if (isTeal) {
    page.drawRectangle({
      x: 0,
      y: A4_H - 112,
      width: A4_W,
      height: 112,
      color: accentColor,
    });
    page.drawText(sanitizePdfText(resume.fullName || 'Your Name'), {
      x: marginX,
      y: A4_H - 46,
      size: 22,
      font: bold,
      color: rgb(1, 1, 1),
    });
    if (resume.headline.trim()) {
      page.drawText(sanitizePdfText(resume.headline), {
        x: marginX,
        y: A4_H - 66,
        size: 11.5,
        font: regular,
        color: rgb(0.88, 0.96, 0.94),
      });
    }
    const contactLine = [resume.phone, resume.email, resume.location, resume.links]
      .filter((s) => s && s.trim())
      .join('  |  ');
    if (contactLine) {
      for (const line of wrapTextLines(contactLine, regular, 9, contentW).slice(0, 2)) {
        page.drawText(line, {
          x: marginX,
          y: A4_H - 88,
          size: 9,
          font: regular,
          color: rgb(0.92, 0.98, 0.96),
        });
      }
    }
    y = A4_H - 130;
  } else {
    page.drawText(sanitizePdfText(resume.fullName || 'Your Name'), {
      x: marginX,
      y,
      size: 22,
      font: bold,
      color: ink,
    });
    y -= 18;
    if (resume.headline.trim()) {
      page.drawText(sanitizePdfText(resume.headline), {
        x: marginX,
        y,
        size: 11.5,
        font: regular,
        color: muted,
      });
      y -= 15;
    }
    const contactLine = [resume.phone, resume.email, resume.location, resume.links]
      .filter((s) => s && s.trim())
      .join('  |  ');
    if (contactLine) {
      for (const line of wrapTextLines(contactLine, regular, 9.2, contentW)) {
        page.drawText(line, { x: marginX, y, size: 9.2, font: regular, color: muted });
        y -= 12;
      }
    }
    y -= 6;
    page.drawLine({
      start: { x: marginX, y },
      end: { x: A4_W - marginX, y },
      thickness: 1.2,
      color: ink,
    });
    y -= 12;
  }

  // Summary
  if (resume.summary.trim()) {
    drawSectionHeading('Professional Summary');
    for (const line of wrapTextLines(resume.summary, regular, 9.8, contentW)) {
      ensureSpace(14);
      page.drawText(line, { x: marginX, y, size: 9.8, font: regular, color: ink });
      y -= 13.5;
    }
  }

  // Experience
  const validExp = resume.experience.filter((e) => e.role.trim() || e.company.trim());
  if (validExp.length > 0) {
    drawSectionHeading('Experience');
    for (const exp of validExp) {
      ensureSpace(32);
      const roleLine = sanitizePdfText([exp.role, exp.company].filter((v) => v.trim()).join(' — '));
      page.drawText(roleLine, { x: marginX, y, size: 10.5, font: bold, color: ink });
      if (exp.period.trim()) {
        const periodText = sanitizePdfText(exp.period);
        const pw = regular.widthOfTextAtSize(periodText, 9);
        page.drawText(periodText, { x: A4_W - marginX - pw, y, size: 9, font: regular, color: muted });
      }
      y -= 14;
      for (const line of wrapTextLines(exp.highlights, regular, 9.5, contentW - 10)) {
        ensureSpace(13);
        const bulletText = line.startsWith('-') || line.startsWith('*') ? line : `• ${line}`;
        page.drawText(sanitizePdfText(bulletText), {
          x: marginX + 6,
          y,
          size: 9.5,
          font: regular,
          color: ink,
        });
        y -= 13;
      }
      y -= 5;
    }
  }

  // Education
  const validEdu = resume.education.filter((e) => e.degree.trim() || e.institution.trim());
  if (validEdu.length > 0) {
    drawSectionHeading('Education');
    for (const edu of validEdu) {
      ensureSpace(28);
      page.drawText(sanitizePdfText(edu.degree || 'Degree'), {
        x: marginX,
        y,
        size: 10.2,
        font: bold,
        color: ink,
      });
      if (edu.year.trim()) {
        const yw = regular.widthOfTextAtSize(sanitizePdfText(edu.year), 9);
        page.drawText(sanitizePdfText(edu.year), {
          x: A4_W - marginX - yw,
          y,
          size: 9,
          font: regular,
          color: muted,
        });
      }
      y -= 13;
      const meta = [edu.institution, edu.details].filter((v) => v.trim()).join(' — ');
      if (meta) {
        for (const line of wrapTextLines(meta, regular, 9.4, contentW)) {
          ensureSpace(12);
          page.drawText(line, { x: marginX, y, size: 9.4, font: regular, color: muted });
          y -= 12.5;
        }
      }
      y -= 4;
    }
  }

  // Skills
  if (resume.skills.trim()) {
    drawSectionHeading('Key Skills');
    for (const line of wrapTextLines(resume.skills, regular, 9.6, contentW)) {
      ensureSpace(13);
      page.drawText(line, { x: marginX, y, size: 9.6, font: regular, color: ink });
      y -= 13;
    }
  }

  // Languages / Certifications
  if (resume.languages.trim()) {
    drawSectionHeading('Languages & Certifications');
    for (const line of wrapTextLines(resume.languages, regular, 9.6, contentW)) {
      ensureSpace(13);
      page.drawText(line, { x: marginX, y, size: 9.6, font: regular, color: ink });
      y -= 13;
    }
  }

  return doc.save();
}

export function downloadBytes(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
