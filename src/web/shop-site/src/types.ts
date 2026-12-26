export interface ShopCounterConfig {
  id: string;
  code: string;
  name: string;
}

export interface ShopServiceConfig {
  id: string;
  code: string;
  name: string;
  description: string;
}

export interface ShopPriceRuleConfig {
  id: string;
  serviceCode: string;
  paperSize: string;
  isColour: boolean;
  isDuplex: boolean;
  unitPricePaise: number;
  minChargePaise: number;
  currencyCode: string;
}

export interface GalleryItem {
  url: string;
  caption: string;
}

export interface ShopSiteConfig {
  slug: string;
  name: string;
  address: string;
  phone: string;
  whatsApp: string;
  mapUrl: string;
  openingHours: Record<string, string>;
  supportInfo: string;
  currencyCode: string;
  isOpenNow: boolean;
  customerPageBaseUrl: string;
  instructions: string[];
  gallery: GalleryItem[];
  counters: ShopCounterConfig[];
  services: ShopServiceConfig[];
  priceRules: ShopPriceRuleConfig[];
}

export interface SignedShopProfileEnvelope {
  format: string;
  algorithm: string;
  keyId: string;
  publicKeySpkiBase64: string;
  canonicalPayloadJson: string;
  signatureBase64: string;
}

function detectDefaultCustomerPageBaseUrl(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  const path = window.location.pathname;
  if (path.endsWith('/site/') || path.endsWith('/site')) {
    return `${window.location.origin}${path.replace(/\/site\/?$/, '/')}`;
  }
  return window.location.origin;
}

export const DEFAULT_SHOP_CONFIG: ShopSiteConfig = {
  slug: 'demo',
  name: 'PrintSetu Local Print Shop',
  address: 'Update shop address in Edit & Preview',
  phone: '',
  whatsApp: '',
  mapUrl: '',
  openingHours: {
    'Mon – Sat': '09:30 AM – 08:30 PM',
    Sunday: 'Closed',
  },
  supportInfo: 'Ask the counter operator for urgent jobs, binding, or paper-type availability.',
  currencyCode: 'INR',
  isOpenNow: true,
  customerPageBaseUrl: detectDefaultCustomerPageBaseUrl(),
  instructions: [
    'Scan the shop or counter QR code with your phone camera.',
    'Choose a PDF, JPG, JPEG, or PNG file and select print options.',
    'Review the shop-calculated quote and confirm to send it to the queue.',
    'Show your order number at the counter to collect your prints.',
  ],
  gallery: [],
  counters: [{ id: 'c1', code: 'C1', name: 'Main Counter' }],
  services: [
    {
      id: 's1',
      code: 'print',
      name: 'Document Printing',
      description: 'B&W and colour A4/A3/A5 prints, single or double sided.',
    },
    {
      id: 's2',
      code: 'passport',
      name: 'Passport & ID Photos',
      description: 'Configurable presets arranged cleanly for print sheets.',
    },
    {
      id: 's3',
      code: 'photocopy',
      name: 'Photocopy & Scanning',
      description: 'Front/back ID layouts and crisp multi-page PDF copies.',
    },
  ],
  priceRules: [
    {
      id: 'pr1',
      serviceCode: 'print',
      paperSize: 'A4',
      isColour: false,
      isDuplex: false,
      unitPricePaise: 200,
      minChargePaise: 0,
      currencyCode: 'INR',
    },
    {
      id: 'pr2',
      serviceCode: 'print',
      paperSize: 'A4',
      isColour: true,
      isDuplex: false,
      unitPricePaise: 1000,
      minChargePaise: 0,
      currencyCode: 'INR',
    },
  ],
};
