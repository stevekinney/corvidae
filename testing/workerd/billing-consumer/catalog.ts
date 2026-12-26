import { defineCatalog, monthly, once } from '@lostgradient/billing/catalog';

const catalog = defineCatalog({
  application: 'sketchbook',
  currency: 'usd',
  seller: 'stripe',
  features: ['export'],
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(1200) },
    },
    'export-pack': {
      name: 'Export pack',
      taxCode: 'txcd_10302000',
      features: ['export'],
      prices: { lifetime: once(2500) },
    },
  },
});

export default catalog;

/** What each feature is called on a page. */
export const featureNames = { export: 'Export your drawings' };
