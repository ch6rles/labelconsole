import type { FieldSpec } from '@labelconsole/ui/client';
import { CATEGORY_OPTIONS, ENTRY_KINDS, KIND_LABEL } from '../categories';

export const KIND_OPTIONS = ENTRY_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }));

/** The fields a person can correct on a record. */
export const entryFields: FieldSpec[] = [
  { name: 'date', label: 'Date', type: 'date' },
  { name: 'kind', label: 'Type', type: 'select', options: KIND_OPTIONS },
  { name: 'payee', label: 'Paid to / from', placeholder: 'e.g. Adobe, or the editor’s name' },
  { name: 'category', label: 'Category', type: 'select', options: CATEGORY_OPTIONS },
  { name: 'amountCents', label: 'Amount', type: 'money', hint: 'The total paid, including tax' },
  { name: 'currency', label: 'Currency', placeholder: 'USD' },
  { name: 'taxCents', label: 'Tax included', type: 'money' },
  { name: 'paymentMethod', label: 'Paid with', placeholder: 'e.g. PayPal, Visa 4242, cash' },
  { name: 'description', label: 'What it was for', full: true },
  { name: 'reference', label: 'Receipt or invoice number' },
  { name: 'feeCents', label: 'Payment fee', type: 'money' },
  { name: 'notes', label: 'Notes', type: 'textarea', full: true, rows: 3 },
];

export const manualFields: FieldSpec[] = [
  { name: 'date', label: 'Date', type: 'date', required: true },
  { name: 'kind', label: 'Type', type: 'select', options: KIND_OPTIONS, required: true },
  { name: 'payee', label: 'Paid to / from', required: true },
  { name: 'category', label: 'Category', type: 'select', options: CATEGORY_OPTIONS, required: true },
  { name: 'amountCents', label: 'Amount', type: 'money', required: true },
  { name: 'currency', label: 'Currency', placeholder: 'USD' },
  { name: 'paymentMethod', label: 'Paid with', placeholder: 'e.g. cash' },
  { name: 'taxCents', label: 'Tax included', type: 'money' },
  { name: 'description', label: 'What it was for', full: true },
  { name: 'notes', label: 'Notes', type: 'textarea', full: true, rows: 2 },
];
