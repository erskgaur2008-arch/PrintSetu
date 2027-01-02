import { describe, expect, it } from 'vitest';
import {
  areCustomerServicesEqual,
  countEnabledCustomerServices,
  CUSTOMER_SERVICE_ITEMS,
  DEFAULT_CUSTOMER_SERVICES,
  normalizeCustomerServices,
} from './types';

describe('customer service settings helpers', () => {
  it('enables all 7 services by default', () => {
    expect(CUSTOMER_SERVICE_ITEMS).toHaveLength(7);
    expect(countEnabledCustomerServices(DEFAULT_CUSTOMER_SERVICES)).toBe(7);
    expect(normalizeCustomerServices(null)).toEqual(DEFAULT_CUSTOMER_SERVICES);
    expect(normalizeCustomerServices(undefined)).toEqual(DEFAULT_CUSTOMER_SERVICES);
  });

  it('normalizes partial or invalid payloads safely', () => {
    const normalized = normalizeCustomerServices({
      document: false,
      passport: true,
      id_card: 'yes',
      converter: false,
    });
    expect(normalized).toEqual({
      document: false,
      passport: true,
      id_card: true,
      batch_photo: true,
      compressor: true,
      signature: true,
      converter: false,
    });
    expect(countEnabledCustomerServices(normalized)).toBe(5);
  });

  it('compares service maps accurately for dirty state detection', () => {
    const copy = { ...DEFAULT_CUSTOMER_SERVICES };
    expect(areCustomerServicesEqual(DEFAULT_CUSTOMER_SERVICES, copy)).toBe(true);
    copy.signature = false;
    expect(areCustomerServicesEqual(DEFAULT_CUSTOMER_SERVICES, copy)).toBe(false);
  });
});
