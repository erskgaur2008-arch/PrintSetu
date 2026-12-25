import type { PrintConfig, PublicPriceRule, PublicTaxRule } from './types';

export function formatMoney(minorUnits: number, currencyCode = 'INR'): string {
  const value = minorUnits / 100;
  try {
    return new Intl.NumberFormat(currencyCode === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currencyCode} ${value.toFixed(2)}`;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Counts selected pages strictly for display estimate.
 * Authoritative inspection and pricing ALWAYS happen on PrintSetu.LocalService.
 */
export function countSelectedPages(
  pageRange: string,
  totalPages: number,
): { valid: boolean; count: number; error?: string } {
  if (totalPages <= 0) {
    return { valid: false, count: 0, error: 'Document has no pages.' };
  }

  const trimmed = pageRange.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') {
    return { valid: true, count: totalPages };
  }

  const selected = new Set<number>();
  const parts = trimmed.split(',').map((p) => p.trim());
  for (const part of parts) {
    if (!part) {
      return { valid: false, count: 0, error: 'Remove empty comma segment.' };
    }
    if (part.includes('-')) {
      const bounds = part.split('-').map((b) => b.trim());
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]) || !/^\d+$/.test(bounds[1])) {
        return { valid: false, count: 0, error: `Invalid range "${part}".` };
      }
      const start = Number(bounds[0]);
      const end = Number(bounds[1]);
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        return { valid: false, count: 0, error: `Range "${part}" exceeds 1–${totalPages}.` };
      }
      if (start > end) {
        return { valid: false, count: 0, error: `Range "${part}" is reversed.` };
      }
      for (let i = start; i <= end; i += 1) {
        selected.add(i);
      }
    } else {
      if (!/^\d+$/.test(part)) {
        return { valid: false, count: 0, error: `Invalid page "${part}".` };
      }
      const page = Number(part);
      if (page < 1 || page > totalPages) {
        return { valid: false, count: 0, error: `Page ${page} exceeds 1–${totalPages}.` };
      }
      selected.add(page);
    }
  }

  return { valid: true, count: selected.size };
}

export function estimatePricePaise(
  rules: PublicPriceRule[],
  taxRules: PublicTaxRule[],
  config: PrintConfig,
  selectedPageCount: number,
  counterId: string | null,
): { matchedRule: PublicPriceRule | null; subtotalPaise: number; taxPaise: number; totalPaise: number } {
  const isColour = config.colorMode === 'colour';
  const isDuplex = config.duplexMode.startsWith('duplex');

  const candidates = rules
    .filter(
      (r) =>
        r.serviceCode.toLowerCase() === config.serviceCode.toLowerCase() &&
        r.paperSize.toLowerCase() === config.paperSize.toLowerCase() &&
        r.isColour === isColour &&
        r.isDuplex === isDuplex &&
        (!r.counterId || (counterId && r.counterId.toLowerCase() === counterId.toLowerCase())),
    )
    .sort((a, b) => {
      const aCounter = a.counterId && counterId && a.counterId.toLowerCase() === counterId.toLowerCase() ? 1 : 0;
      const bCounter = b.counterId && counterId && b.counterId.toLowerCase() === counterId.toLowerCase() ? 1 : 0;
      if (aCounter !== bCounter) return bCounter - aCounter;
      return b.ruleVersion - a.ruleVersion;
    });

  const rule = candidates[0] ?? null;
  if (!rule || selectedPageCount <= 0 || config.copies <= 0) {
    return { matchedRule: null, subtotalPaise: 0, taxPaise: 0, totalPaise: 0 };
  }

  const raw = selectedPageCount * config.copies * rule.unitPricePaise;
  const subtotal = Math.max(raw, rule.minChargePaise);
  const activeTax = taxRules.length > 0 ? [...taxRules].sort((a, b) => b.rateBasisPoints - a.rateBasisPoints)[0] : null;

  let tax = 0;
  let total = subtotal;
  if (activeTax && activeTax.rateBasisPoints > 0) {
    if (activeTax.isInclusive) {
      const net = Math.round((subtotal * 10000) / (10000 + activeTax.rateBasisPoints));
      tax = subtotal - net;
      total = subtotal;
    } else {
      tax = Math.floor((subtotal * activeTax.rateBasisPoints + 5000) / 10000);
      total = subtotal + tax;
    }
  }

  return { matchedRule: rule, subtotalPaise: subtotal, taxPaise: tax, totalPaise: total };
}

export function formatJobStatusLabel(status: string): string {
  switch (status) {
    case 'quoted':
      return 'Quote Ready';
    case 'accepted':
      return 'Confirmed';
    case 'queued':
      return 'In Print Queue';
    case 'processing':
      return 'Sending to Printer';
    case 'spooler_submitted':
    case 'awaiting_operator_confirmation':
      return 'Printing at Counter';
    case 'spooler_uncertain':
      return 'Operator Checking Output';
    case 'completed':
      return 'Ready for Collection';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Needs Counter Help';
    case 'expired':
      return 'Expired';
    default:
      return status.replace(/_/g, ' ');
  }
}

export function isTerminalJobStatus(status: string): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'expired';
}
