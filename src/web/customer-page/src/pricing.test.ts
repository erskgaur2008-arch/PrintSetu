import { describe, expect, it } from 'vitest';
import {
  countSelectedPages,
  estimatePricePaise,
  formatJobStatusLabel,
  formatMoney,
  isTerminalJobStatus,
} from './pricing';
import type { PrintConfig, PublicPriceRule } from './types';

describe('customer-page pricing helpers', () => {
  const baseConfig: PrintConfig = {
    serviceCode: 'print',
    paperSize: 'A4',
    colorMode: 'bw',
    orientation: 'portrait',
    duplexMode: 'simplex',
    scalingMode: 'fit',
    copies: 2,
    pageRange: 'all',
  };

  const rules: PublicPriceRule[] = [
    {
      id: 'r1',
      serviceCode: 'print',
      counterId: null,
      paperSize: 'A4',
      isColour: false,
      isDuplex: false,
      unitPricePaise: 200,
      minChargePaise: 500,
      currencyCode: 'INR',
      ruleVersion: 1,
    },
    {
      id: 'r2',
      serviceCode: 'print',
      counterId: 'c1',
      paperSize: 'A4',
      isColour: false,
      isDuplex: false,
      unitPricePaise: 150,
      minChargePaise: 0,
      currencyCode: 'INR',
      ruleVersion: 2,
    },
  ];

  it('formats INR minor units cleanly', () => {
    expect(formatMoney(1250, 'INR')).toContain('12.50');
    expect(formatMoney(0, 'INR')).toContain('0.00');
  });

  it('parses valid and invalid page ranges safely', () => {
    expect(countSelectedPages('all', 6)).toEqual({ valid: true, count: 6 });
    expect(countSelectedPages('1, 3-5, 4', 6)).toEqual({ valid: true, count: 4 });
    expect(countSelectedPages('7', 6).valid).toBe(false);
    expect(countSelectedPages('5-2', 6).valid).toBe(false);
    expect(countSelectedPages('1,,3', 6).valid).toBe(false);
  });

  it('applies minimum charge, counter override precedence, and exclusive tax', () => {
    const min = estimatePricePaise(rules, [], { ...baseConfig, copies: 1 }, 2, null);
    expect(min.subtotalPaise).toBe(500);
    expect(min.totalPaise).toBe(500);

    const counter = estimatePricePaise(
      rules,
      [{ id: 't1', name: 'GST', rateBasisPoints: 1800, isInclusive: false }],
      baseConfig,
      10,
      'c1',
    );
    expect(counter.matchedRule?.id).toBe('r2');
    expect(counter.subtotalPaise).toBe(3000);
    expect(counter.taxPaise).toBe(540);
    expect(counter.totalPaise).toBe(3540);
  });

  it('maps job lifecycle states cleanly', () => {
    expect(formatJobStatusLabel('awaiting_operator_confirmation')).toBe('Printing at Counter');
    expect(isTerminalJobStatus('completed')).toBe(true);
    expect(isTerminalJobStatus('spooler_uncertain')).toBe(false);
  });
});
