import { describe, expect, it } from 'vitest';
import { filterPhysicalPrinters, isVirtualPrinter } from './printerFilter';

describe('printerFilter', () => {
  it('filters out common Windows virtual printers', () => {
    expect(isVirtualPrinter('Microsoft XPS Document Writer')).toBe(true);
    expect(isVirtualPrinter('Microsoft Print to PDF')).toBe(true);
    expect(isVirtualPrinter('Fax')).toBe(true);
    expect(isVirtualPrinter('OneNote (Desktop)')).toBe(true);
    expect(isVirtualPrinter('Send To OneNote 16')).toBe(true);
    expect(isVirtualPrinter('Adobe PDF')).toBe(true);
    expect(isVirtualPrinter('Brother PC-FAX v.2.2')).toBe(true);
    expect(isVirtualPrinter('HP OfficeJet Pro Fax')).toBe(true);
    expect(isVirtualPrinter('Custom Queue', '', 'PORTPROMPT:')).toBe(true);
    expect(isVirtualPrinter('Custom Queue', '', 'SHRFAX:')).toBe(true);
  });

  it('keeps real physical printers', () => {
    const printers = [
      { name: 'Microsoft XPS Document Writer', status: 'online', isDefault: false },
      { name: 'Microsoft Print to PDF', status: 'online', isDefault: false },
      { name: 'Fax', status: 'online', isDefault: false },
      { name: 'Brother HL-3150CDN series', status: 'online', isDefault: true },
      { name: 'HP LaserJet Pro MFP M428fdw', status: 'online', isDefault: false },
      { name: 'Canon G2010 series', status: 'online', isDefault: false },
      { name: 'EPSON L3250 Series', status: 'online', isDefault: false },
      { name: 'Kyocera ECOSYS M2040dn', status: 'online', isDefault: false },
      { name: 'KONICA MINOLTA bizhub C224e', status: 'online', isDefault: false },
    ];

    expect(filterPhysicalPrinters(printers).map((p) => p.name)).toEqual([
      'Brother HL-3150CDN series',
      'HP LaserJet Pro MFP M428fdw',
      'Canon G2010 series',
      'EPSON L3250 Series',
      'Kyocera ECOSYS M2040dn',
      'KONICA MINOLTA bizhub C224e',
    ]);
  });
});
