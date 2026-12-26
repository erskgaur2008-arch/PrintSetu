import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  buildEditedPdf,
  buildResumePdf,
  inspectPdfPageCount,
  parseExtractRange,
} from './pdfEngine';

describe('pdfEngine (MIT pdf-lib)', () => {
  it('parses extract ranges cleanly and ignores invalid entries', () => {
    expect(parseExtractRange('all', 5)).toEqual([0, 1, 2, 3, 4]);
    expect(parseExtractRange('1, 3-5, 4', 5)).toEqual([0, 2, 3, 4]);
    expect(parseExtractRange('2-1', 5)).toEqual([0, 1]);
    expect(parseExtractRange('99, abc', 5)).toEqual([]);
  });

  it('reorders, merges, rotates, and watermarks real PDF bytes', async () => {
    const docA = await PDFDocument.create();
    docA.addPage([400, 600]);
    docA.addPage([400, 600]);
    const bytesA = await docA.save();

    const docB = await PDFDocument.create();
    docB.addPage([500, 700]);
    const bytesB = await docB.save();

    expect(await inspectPdfPageCount(bytesA)).toBe(2);

    const edited = await buildEditedPdf(
      [bytesA, bytesB],
      [
        { docIndex: 0, sourceIndex: 1, rotationDeg: 90 },
        { docIndex: 1, sourceIndex: 0, rotationDeg: 0 },
      ],
      { text: 'SELF ATTESTED', opacity: 0.25, fontSize: 32, position: 'diagonal', colorHex: '#0F5C52' },
    );

    const parsed = await PDFDocument.load(edited);
    expect(parsed.getPageCount()).toBe(2);
    expect(parsed.getPage(0).getRotation().angle).toBe(90);
    expect(parsed.getPage(1).getRotation().angle).toBe(0);
  });

  it('generates a valid vector A4 resume PDF in both templates', async () => {
    const sample = {
      fullName: 'Aarav Sharma',
      headline: 'Operations Executive',
      email: 'aarav@example.com',
      phone: '+91 98765 43210',
      location: 'Jaipur, India',
      links: 'linkedin.com/in/aarav',
      summary: 'Detail-oriented operations specialist focused on local retail workflows.',
      skills: 'Excel, Inventory, Customer Service, Hindi & English',
      languages: 'Hindi (Native), English (Fluent)',
      template: 'modern_teal' as const,
      experience: [
        {
          role: 'Store Coordinator',
          company: 'Print Point',
          period: '2023 – Present',
          highlights: 'Handled 150+ daily print orders.\nReduced turnaround time by 30%.',
        },
      ],
      education: [
        {
          degree: 'B.Com',
          institution: 'University of Rajasthan',
          year: '2022',
          details: 'First Division',
        },
      ],
    };

    const pdfTeal = await buildResumePdf(sample);
    const parsedTeal = await PDFDocument.load(pdfTeal);
    expect(parsedTeal.getPageCount()).toBe(1);
    const { width, height } = parsedTeal.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);

    const pdfClassic = await buildResumePdf({ ...sample, template: 'classic' });
    const parsedClassic = await PDFDocument.load(pdfClassic);
    expect(parsedClassic.getPageCount()).toBe(1);
  });
});
