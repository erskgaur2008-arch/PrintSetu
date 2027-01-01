import type { SyncedPrinter } from './types';

const EXACT_VIRTUAL_NAMES = new Set([
  'fax',
  'microsoft print to pdf',
  'microsoft xps document writer',
  'onenote',
  'onenote (desktop)',
  'send to onenote',
  'root print queue',
]);

const VIRTUAL_NAME_SUBSTRINGS = [
  'microsoft print to pdf',
  'microsoft xps document writer',
  'microsoft shared fax',
  'send to onenote',
  'onenote for windows',
  'onenote (desktop)',
  'adobe pdf',
  'foxit reader pdf',
  'foxit pdf editor printer',
  'foxit phantompdf',
  'pdfcreator',
  'cutepdf',
  'dopdf',
  'bullzip pdf',
  'nitro pdf',
  'primopdf',
  'wps pdf',
  'pdf24',
  'save as pdf',
  'pc-fax',
  'pc fax',
  'fax printer',
  'shared fax',
  'anydesk printer',
  'teamviewer',
  'snagit',
  'journal note writer',
];

const VIRTUAL_PORT_PREFIXES = [
  'portprompt:',
  'shrfax:',
  'nul:',
  'file:',
  'foxit_pdf:',
  'pdfcreator:',
  'dopdf:',
];

export function isVirtualPrinter(name: string, driverName = '', portName = ''): boolean {
  const n = name.trim().toLowerCase();
  const d = driverName.trim().toLowerCase();
  const p = portName.trim().toLowerCase();

  if (n) {
    if (EXACT_VIRTUAL_NAMES.has(n)) return true;
    if (VIRTUAL_NAME_SUBSTRINGS.some((s) => n.includes(s))) return true;
    if (n.endsWith(' fax') || n.startsWith('fax ') || n.startsWith('send to onenote') || n.startsWith('onenote')) {
      return true;
    }
  }

  if (d) {
    if (EXACT_VIRTUAL_NAMES.has(d)) return true;
    if (VIRTUAL_NAME_SUBSTRINGS.some((s) => d.includes(s))) return true;
    if (d.includes('shared fax')) return true;
  }

  if (p && VIRTUAL_PORT_PREFIXES.some((prefix) => p.startsWith(prefix))) {
    return true;
  }

  return false;
}

export function filterPhysicalPrinters(printers: SyncedPrinter[]): SyncedPrinter[] {
  return printers.filter((p) => !isVirtualPrinter(p.name));
}
