import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUSTOMER_SERVICES,
  getFirstEnabledService,
  normalizeCustomerServices,
} from './types';

describe('customer page service filtering helpers', () => {
  it('defaults all services to enabled', () => {
    expect(normalizeCustomerServices(null)).toEqual(DEFAULT_CUSTOMER_SERVICES);
    expect(getFirstEnabledService(DEFAULT_CUSTOMER_SERVICES)).toBe('document');
  });

  it('selects the first enabled service when earlier services are turned off', () => {
    const subset = normalizeCustomerServices({
      document: false,
      passport: false,
      id_card: true,
      batch_photo: false,
      compressor: false,
      signature: false,
      converter: true,
    });
    expect(getFirstEnabledService(subset)).toBe('id_card');
  });

  it('returns null when every service is disabled', () => {
    const none = normalizeCustomerServices({
      document: false,
      passport: false,
      id_card: false,
      batch_photo: false,
      compressor: false,
      signature: false,
      converter: false,
    });
    expect(getFirstEnabledService(none)).toBeNull();
  });
});
