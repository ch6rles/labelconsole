import type { ModuleManifest } from '@labelconsole/core/modules';

export const RECORDS_SECTION = { id: 'records', label: 'Taxes & records', icon: 'receipt_long', sub: 'Receipts, payments, PayPal', order: 55 };

export const manifest: ModuleManifest = {
  id: 'records',
  name: 'Taxes & records',
  description: 'Snap a receipt or payment screenshot and Claude logs it and files it in Drive by year, month and day. Connect PayPal and payments to editors and purchases log themselves.',
  icon: 'receipt_long',
  plans: ['starter', 'growth', 'scale'],
  dependsOn: ['drive'],
  permissions: [
    { key: 'records:read', description: 'View receipts, payments and tax records', sensitive: true },
    { key: 'records:write', description: 'Upload receipts, correct entries and sync PayPal', sensitive: true },
    { key: 'records:delete', description: 'Delete tax records', sensitive: true },
  ],
  nav: [
    {
      section: RECORDS_SECTION,
      tabs: [
        { id: 'records', label: 'Records', href: '/records', permission: 'records:read', order: 10 },
        { id: 'summary', label: 'Tax summary', href: '/records/summary', permission: 'records:read', order: 20 },
        { id: 'paypal', label: 'PayPal', href: '/records/paypal', permission: 'records:read', order: 30 },
      ],
    },
  ],
  events: { emits: [], listens: [] },
  tools: [],
};
