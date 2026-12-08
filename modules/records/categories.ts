/** Shared, client-safe lists for Taxes & records. */

export const ENTRY_KINDS = ['expense', 'income', 'refund'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const KIND_LABEL: Record<EntryKind, string> = { expense: 'Money out', income: 'Money in', refund: 'Refund' };

/**
 * Categories close to the lines of a US Schedule C, named the way a label
 * talks. An accountant can map them to any country's forms from the export.
 */
export const CATEGORIES = [
  'editing',
  'contractors',
  'advertising',
  'promotion',
  'distribution',
  'software',
  'equipment',
  'studio',
  'royalties_paid',
  'legal',
  'fees',
  'travel',
  'meals',
  'office',
  'education',
  'sales',
  'royalties_received',
  'other_income',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  editing: 'Video & content editing',
  contractors: 'Contractors & freelancers',
  advertising: 'Advertising (paid ads)',
  promotion: 'Promotion & playlisting',
  distribution: 'Distribution & release costs',
  software: 'Software & subscriptions',
  equipment: 'Equipment & gear',
  studio: 'Studio, mixing & mastering',
  royalties_paid: 'Royalties & advances paid',
  legal: 'Legal & professional',
  fees: 'Bank & payment fees',
  travel: 'Travel',
  meals: 'Meals',
  office: 'Office & supplies',
  education: 'Courses & education',
  sales: 'Sales & merch income',
  royalties_received: 'Royalties received',
  other_income: 'Other income',
  other: 'Other',
};

export const CATEGORY_OPTIONS = CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }));

export const ENTRY_STATUSES = ['processing', 'review', 'logged', 'failed'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];
export const STATUS_LABEL: Record<EntryStatus, string> = { processing: 'Reading…', review: 'Check this', logged: 'Logged', failed: 'Could not read' };

export const SOURCES = ['upload', 'paypal', 'manual'] as const;
export type EntrySource = (typeof SOURCES)[number];
export const SOURCE_LABEL: Record<EntrySource, string> = { upload: 'Upload', paypal: 'PayPal', manual: 'Typed in' };

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The Drive folder a dated record lives in: "Tax Records/2026/12 December/08". */
export const ROOT_FOLDER = 'Tax Records';
export const INBOX_FOLDER = `${ROOT_FOLDER}/Inbox`;
export function folderPathFor(date: string) {
  const [y, m, d] = date.split('-');
  return `${ROOT_FOLDER}/${y}/${m} ${MONTHS[Number(m) - 1]}/${d}`;
}
