import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenantColumns, ts } from '@labelconsole/core/db/columns';
import type { Category, EntryKind, EntrySource, EntryStatus } from '../categories';

/** What Claude read from a receipt, kept beside the entry so a person can compare. */
export type ReadOut = {
  documentType: string | null;
  confidence: 'high' | 'medium' | 'low';
  lineItems: Array<{ description: string; amount: number | null }>;
  issues: string | null;
  model?: string;
};

/**
 * One money movement for the books: a receipt or payment screenshot someone
 * uploaded, a PayPal transaction, or a line typed in by hand. Amounts are
 * positive minor units; `kind` says which way the money went.
 */
export const recordEntries = pgTable(
  'record_entries',
  {
    ...tenantColumns(),
    source: text('source').$type<EntrySource>().notNull(),
    status: text('status').$type<EntryStatus>().notNull().default('logged'),
    kind: text('kind').$type<EntryKind>().notNull().default('expense'),
    /** The day the money moved (the receipt's date, not the upload's). Null until read. */
    date: date('date'),
    /** Who was paid, or who paid. */
    payee: text('payee'),
    description: text('description'),
    amountCents: integer('amount_cents'),
    currency: text('currency').notNull().default('USD'),
    taxCents: integer('tax_cents'),
    /** Processor fee on the payment (PayPal's fee), when known. */
    feeCents: integer('fee_cents'),
    category: text('category').$type<Category>(),
    paymentMethod: text('payment_method'),
    /** Receipt, invoice or order number. */
    reference: text('reference'),
    notes: text('notes'),
    /** The receipt itself, or the PayPal record written for it, in Drive. */
    fileId: uuid('file_id'),
    /** PayPal transaction id. */
    externalId: text('external_id'),
    /** Who the payment went to, when they are in Network (an editor, say). */
    contactId: uuid('contact_id'),
    counterpartyEmail: text('counterparty_email'),
    readOut: jsonb('read_out').$type<ReadOut>(),
    error: text('error'),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: ts('confirmed_at'),
  },
  (t) => [
    index('record_entries_date_idx').on(t.orgId, t.date),
    index('record_entries_status_idx').on(t.orgId, t.status),
    uniqueIndex('record_entries_external_idx').on(t.orgId, t.source, t.externalId).where(sql`${t.externalId} is not null`),
  ],
);

/** Per-label PayPal sync state. */
export const recordSync = pgTable(
  'record_sync',
  {
    ...tenantColumns(),
    /** Transactions up to here have been read. */
    syncedThrough: ts('synced_through'),
    lastRunAt: ts('last_run_at'),
    lastError: text('last_error'),
    lastAdded: integer('last_added').notNull().default(0),
    /** Also log money received (sales, payments from fans or partners). */
    includeIncoming: boolean('include_incoming').notNull().default(true),
    /** Read PayPal every few hours without anyone pressing Sync. */
    autoSync: boolean('auto_sync').notNull().default(true),
    /** How far back the first sync reaches. */
    startFrom: date('start_from'),
  },
  (t) => [uniqueIndex('record_sync_org_idx').on(t.orgId)],
);

export type RecordEntry = typeof recordEntries.$inferSelect;
export type RecordSync = typeof recordSync.$inferSelect;
