import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { ServiceContext } from '@labelconsole/core/context';
import { organizations } from '@labelconsole/core/db/schema';
import { NotFoundError, ValidationError } from '@labelconsole/core/errors';
import { enqueueAfterCommit } from '@labelconsole/core/queue';
import { getCredentialHandle } from '@labelconsole/core/vault';
import { deleteFile, ensureFolderPath, getFile, mimeFor, storeFile, updateFile } from '@labelconsole/drive/service';
import { contacts } from '@labelconsole/network/schema';
import { CATEGORIES, CATEGORY_LABEL, ENTRY_KINDS, ENTRY_STATUSES, INBOX_FOLDER, KIND_LABEL, SOURCES, SOURCE_LABEL, folderPathFor, type Category, type EntryKind } from '../categories';
import type { ReceiptRead } from '../extract';
import { classify, localDate, type PayPalTx } from '../paypal';
import { recordEntries, recordSync, type RecordEntry } from '../schema';

export const READ = 'records:read';
export const WRITE = 'records:write';
export const DELETE = 'records:delete';

/** What can be read: photos and screenshots Claude can see, and PDFs. */
const READABLE = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/;
const MAX_BYTES = 20 * 1024 * 1024;

const money = (cents: number | null | undefined, currency: string) => (cents == null ? '' : `${(cents / 100).toFixed(2)} ${currency}`);
const clean = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? null);

async function audit(ctx: ServiceContext, action: string, e: Pick<RecordEntry, 'id' | 'payee' | 'description'>, after?: Record<string, unknown>) {
  await ctx.audit({ action, module: 'records', targetType: 'record', targetId: e.id, targetLabel: e.payee ?? e.description ?? 'Record', after, readPermission: READ });
}

async function orgTimeZone(ctx: ServiceContext) {
  const [o] = await ctx.tx.select({ settings: organizations.settings }).from(organizations).where(eq(organizations.id, ctx.orgId));
  return (o?.settings as { timezone?: string } | undefined)?.timezone ?? 'UTC';
}

/* ------------------------------------------------------------ upload --- */

export async function uploadReceipt(ctx: ServiceContext, file: { name: string; mime: string; body: ReadableStream<Uint8Array> | Buffer }, opts: { note?: string | null } = {}) {
  ctx.assert(WRITE);
  const mime = (file.mime || '').toLowerCase();
  if (/heic|heif/.test(mime) || /\.(heic|heif)$/i.test(file.name)) {
    throw new ValidationError('iPhone HEIC photos can’t be read yet. Take a screenshot of the photo, or set Camera → Formats → Most Compatible, and upload that.');
  }
  if (!READABLE.test(mimeFor(file.name, file.mime))) throw new ValidationError('Upload a photo or screenshot (JPG, PNG, WebP) or a PDF');
  if (Buffer.isBuffer(file.body) && file.body.length > MAX_BYTES) throw new ValidationError('Receipts must be under 20 MB');
  const folder = await ensureFolderPath(ctx, INBOX_FOLDER);
  // The file's own checks run as it streams in (type sniffing, size); a mislabelled file is refused there.
  const stored = await storeFile(ctx, { name: file.name, mime: file.mime, body: file.body, folderId: folder.id, confidential: true, kind: mimeFor(file.name, file.mime) === 'application/pdf' ? 'document' : 'image' });
  const note = opts.note?.trim().slice(0, 500) || null;
  const [row] = await ctx.tx.insert(recordEntries).values({ source: 'upload', status: 'processing', fileId: stored.id, notes: note, description: null }).returning();
  await audit(ctx, 'record.uploaded', { id: row.id, payee: null, description: stored.name }, { file: stored.name });
  enqueueAfterCommit(ctx, 'records.read', { entryId: row.id }, { jobId: `records-read-${row.id}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
  return row;
}

/** Read it again (after a failure, or once an Anthropic key is added). */
export async function rereadEntry(ctx: ServiceContext, id: string) {
  ctx.assert(WRITE);
  const e = await getEntryRow(ctx, id);
  if (!e.fileId || e.source !== 'upload') throw new ValidationError('Only uploaded receipts can be read again');
  await ctx.tx.update(recordEntries).set({ status: 'processing', error: null }).where(eq(recordEntries.id, id));
  enqueueAfterCommit(ctx, 'records.read', { entryId: id }, { jobId: `records-read-${id}-${Date.now()}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 } });
  return { ok: true };
}

/** Apply what Claude read, then move and rename the file into its date folder. */
export async function applyRead(ctx: ServiceContext, id: string, read: ReceiptRead, model?: string) {
  const e = await getEntryRow(ctx, id);
  const date = read.date && /^\d{4}-\d{2}-\d{2}$/.test(read.date) && !Number.isNaN(Date.parse(read.date)) ? read.date : null;
  const amountCents = read.total != null && Number.isFinite(read.total) ? Math.round(Math.abs(read.total) * 100) : null;
  const confident = read.isFinancialRecord && read.confidence === 'high' && Boolean(date) && amountCents !== null && Boolean(read.payee);
  const issues = read.isFinancialRecord ? read.issues : 'This doesn’t look like a receipt or payment. Check it, or delete it.';
  const [after] = await ctx.tx
    .update(recordEntries)
    .set({
      status: confident ? 'logged' : 'review',
      kind: read.kind,
      date,
      payee: read.payee?.slice(0, 200) ?? null,
      description: read.description?.slice(0, 500) ?? null,
      amountCents,
      currency: (read.currency ?? 'USD').toUpperCase().slice(0, 3),
      taxCents: read.tax != null && Number.isFinite(read.tax) ? Math.round(Math.abs(read.tax) * 100) : null,
      category: read.category,
      paymentMethod: read.paymentMethod?.slice(0, 100) ?? null,
      reference: read.reference?.slice(0, 100) ?? null,
      readOut: { documentType: read.documentType, confidence: read.confidence, lineItems: read.lineItems.slice(0, 20), issues, model },
      error: null,
    })
    .where(eq(recordEntries.id, e.id))
    .returning();
  await fileEntry(ctx, after);
  await audit(ctx, 'record.read', after, { status: after.status, date: after.date, amount: money(after.amountCents, after.currency) });
  return after;
}

export async function markReadFailed(ctx: ServiceContext, id: string, message: string) {
  await ctx.tx.update(recordEntries).set({ status: 'failed', error: message.slice(0, 500) }).where(eq(recordEntries.id, id));
}

/** The name a record's file gets in Drive: "2026-12-08 Adobe 54.99 USD.png". */
export function fileNameFor(e: Pick<RecordEntry, 'date' | 'payee' | 'description' | 'amountCents' | 'currency' | 'source'>, ext: string | null) {
  const parts = [e.date ?? 'Undated', e.source === 'paypal' ? 'PayPal' : null, e.payee ?? e.description ?? 'Receipt', money(e.amountCents, e.currency) || null].filter(Boolean) as string[];
  return `${clean(parts.join(' ')).slice(0, 200)}${ext ? `.${ext}` : ''}`;
}

/** Keep the file where its date says: Tax Records/YYYY/MM Month/DD (or the Inbox while undated). */
export async function fileEntry(ctx: ServiceContext, e: RecordEntry) {
  if (!e.fileId) return;
  let file;
  try {
    file = await getFile(ctx, e.fileId);
  } catch (err) {
    if (err instanceof NotFoundError) return; // removed from Drive by hand: the entry stands on its own
    throw err;
  }
  if (file.deletedAt) return;
  const folder = await ensureFolderPath(ctx, e.date ? folderPathFor(e.date) : INBOX_FOLDER);
  const name = fileNameFor(e, extOf(file.name));
  if (file.folderId === folder.id && file.name === name) return;
  await updateFile(ctx, file.id, { folderId: folder.id, name });
}

/* -------------------------------------------------------------- read --- */

export const ListQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  status: z.enum(ENTRY_STATUSES).optional(),
  source: z.enum(SOURCES).optional(),
  category: z.enum(CATEGORIES).optional(),
  kind: z.enum(ENTRY_KINDS).optional(),
  q: z.string().trim().max(100).optional(),
});

function listConds(q: Partial<z.infer<typeof ListQuery>>) {
  const conds: SQL[] = [];
  if (q.year) {
    const from = `${q.year}-${String(q.month ?? 1).padStart(2, '0')}-01`;
    const to = q.month ? (q.month === 12 ? `${q.year + 1}-01-01` : `${q.year}-${String(q.month + 1).padStart(2, '0')}-01`) : `${q.year + 1}-01-01`;
    conds.push(sql`${recordEntries.date} >= ${from}::date and ${recordEntries.date} < ${to}::date`);
  }
  // "Check these" covers both what Claude wasn't sure about and what it couldn't read.
  if (q.status) conds.push(q.status === 'review' ? inArray(recordEntries.status, ['review', 'failed']) : eq(recordEntries.status, q.status));
  if (q.source) conds.push(eq(recordEntries.source, q.source));
  if (q.category) conds.push(eq(recordEntries.category, q.category));
  if (q.kind) conds.push(eq(recordEntries.kind, q.kind));
  if (q.q) {
    const like = `%${q.q.replace(/[%_]/g, '\\$&')}%`;
    conds.push(or(ilike(recordEntries.payee, like), ilike(recordEntries.description, like), ilike(recordEntries.reference, like), ilike(recordEntries.notes, like))!);
  }
  return conds;
}

export async function listEntries(ctx: ServiceContext, q: Partial<z.infer<typeof ListQuery>> = {}) {
  ctx.assert(READ);
  const conds = listConds(q);
  // Anything still being read or waiting for a date shows whatever year is picked, so nothing gets lost.
  const where = q.year && !q.status ? or(and(...conds), and(isNull(recordEntries.date), ...listConds({ ...q, year: undefined, month: undefined }))) : conds.length ? and(...conds) : undefined;
  return ctx.tx
    .select()
    .from(recordEntries)
    .where(where)
    .orderBy(sql`${recordEntries.date} desc nulls first`, desc(recordEntries.createdAt))
    .limit(2000);
}

async function getEntryRow(ctx: ServiceContext, id: string) {
  const [e] = await ctx.tx.select().from(recordEntries).where(eq(recordEntries.id, id));
  if (!e) throw new NotFoundError('Record');
  return e;
}

export async function getEntry(ctx: ServiceContext, id: string) {
  ctx.assert(READ);
  const entry = await getEntryRow(ctx, id);
  let file = null;
  if (entry.fileId) {
    try {
      const f = await getFile(ctx, entry.fileId);
      file = f.deletedAt ? null : f;
    } catch {
      file = null;
    }
  }
  const [contact] = entry.contactId ? await ctx.tx.select({ id: contacts.id, name: contacts.name, type: contacts.type }).from(contacts).where(eq(contacts.id, entry.contactId)) : [];
  return { entry, file, contact: contact ?? null };
}

/** For the processing indicator: are any uploads still being read? */
export async function readingStatus(ctx: ServiceContext) {
  ctx.assert(READ);
  const [r] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(recordEntries).where(eq(recordEntries.status, 'processing'));
  return { status: (r?.n ?? 0) > 0 ? 'busy' : 'idle', processing: r?.n ?? 0 };
}

export async function years(ctx: ServiceContext) {
  ctx.assert(READ);
  const rows = await ctx.tx.select({ y: sql<number>`distinct extract(year from ${recordEntries.date})::int` }).from(recordEntries).where(sql`${recordEntries.date} is not null`);
  const ys = new Set(rows.map((r) => r.y));
  ys.add(new Date().getUTCFullYear());
  return [...ys].sort((a, b) => b - a);
}

/* ------------------------------------------------------------- write --- */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-08').refine((d) => !Number.isNaN(Date.parse(d)), 'Not a real date');
const cents = z.number().int().min(0).max(1_000_000_000);

export const EntryPatch = z
  .object({
    kind: z.enum(ENTRY_KINDS),
    date: dateStr.nullable(),
    payee: z.string().trim().max(200).nullable(),
    description: z.string().trim().max(500).nullable(),
    amountCents: cents.nullable(),
    currency: z.string().trim().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code, e.g. USD').transform((c) => c.toUpperCase()),
    taxCents: cents.nullable(),
    feeCents: cents.nullable(),
    category: z.enum(CATEGORIES).nullable(),
    paymentMethod: z.string().trim().max(100).nullable(),
    reference: z.string().trim().max(100).nullable(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .partial();

export async function updateEntry(ctx: ServiceContext, id: string, patch: z.infer<typeof EntryPatch>) {
  ctx.assert(WRITE);
  const before = await getEntryRow(ctx, id);
  if (before.status === 'processing') throw new ValidationError('This receipt is still being read. Try again in a moment.');
  const [after] = await ctx.tx.update(recordEntries).set(patch).where(eq(recordEntries.id, id)).returning();
  if (['date', 'payee', 'description', 'amountCents', 'currency'].some((k) => k in patch)) await fileEntry(ctx, after);
  await audit(ctx, 'record.updated', after, patch);
  return after;
}

/** A person checked it: it counts as logged. */
export async function confirmEntry(ctx: ServiceContext, id: string) {
  ctx.assert(WRITE);
  const e = await getEntryRow(ctx, id);
  if (!e.date || e.amountCents == null) throw new ValidationError('Add the date and amount first');
  const [after] = await ctx.tx.update(recordEntries).set({ status: 'logged', confirmedBy: ctx.actor.type === 'user' ? ctx.actor.id : null, confirmedAt: new Date(), error: null }).where(eq(recordEntries.id, id)).returning();
  await audit(ctx, 'record.confirmed', after);
  return after;
}

export const ManualInput = z.object({
  kind: z.enum(ENTRY_KINDS).default('expense'),
  date: dateStr,
  payee: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).nullable().optional(),
  amountCents: cents,
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((c) => c.toUpperCase()).default('USD'),
  taxCents: cents.nullable().optional(),
  category: z.enum(CATEGORIES).default('other'),
  paymentMethod: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

/** Cash and anything without a receipt. */
export async function createEntry(ctx: ServiceContext, input: z.input<typeof ManualInput>) {
  ctx.assert(WRITE);
  const v = ManualInput.parse(input);
  const [row] = await ctx.tx
    .insert(recordEntries)
    .values({ ...v, source: 'manual', status: 'logged', confirmedBy: ctx.actor.type === 'user' ? ctx.actor.id : null, confirmedAt: new Date() })
    .returning();
  await audit(ctx, 'record.created', row, { amount: money(row.amountCents, row.currency), date: row.date });
  return row;
}

/** Removes the entry, and its file too when the person may delete Drive files. */
export async function deleteEntry(ctx: ServiceContext, id: string) {
  ctx.assert(DELETE);
  const e = await getEntryRow(ctx, id);
  let fileKept = false;
  if (e.fileId) {
    if (ctx.can('drive:delete')) {
      try {
        await deleteFile(ctx, e.fileId);
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
      }
    } else fileKept = true;
  }
  await ctx.tx.delete(recordEntries).where(eq(recordEntries.id, id));
  await audit(ctx, 'record.deleted', e, { fileKept });
  return { ok: true, fileKept };
}

/* ----------------------------------------------------------- summary --- */

export type YearSummary = {
  year: number;
  /** Per currency, never added across currencies. */
  currencies: Array<{
    currency: string;
    outCents: number;
    inCents: number;
    refundCents: number;
    taxCents: number;
    feeCents: number;
    byCategory: Array<{ category: Category | null; kind: EntryKind; cents: number; count: number }>;
    byMonth: Array<{ month: number; outCents: number; inCents: number }>;
  }>;
  counts: { logged: number; review: number; processing: number; failed: number; withoutFile: number };
};

export async function yearSummary(ctx: ServiceContext, year: number): Promise<YearSummary> {
  ctx.assert(READ);
  const range = sql`${recordEntries.date} >= ${`${year}-01-01`}::date and ${recordEntries.date} < ${`${year + 1}-01-01`}::date`;
  const [cats, months, counts] = await Promise.all([
    ctx.tx
      .select({ currency: recordEntries.currency, kind: recordEntries.kind, category: recordEntries.category, cents: sql<number>`coalesce(sum(${recordEntries.amountCents}),0)::bigint`, tax: sql<number>`coalesce(sum(${recordEntries.taxCents}),0)::bigint`, fee: sql<number>`coalesce(sum(${recordEntries.feeCents}),0)::bigint`, n: sql<number>`count(*)::int` })
      .from(recordEntries)
      .where(and(range, inArray(recordEntries.status, ['logged', 'review'])))
      .groupBy(recordEntries.currency, recordEntries.kind, recordEntries.category),
    ctx.tx
      .select({ currency: recordEntries.currency, month: sql<number>`extract(month from ${recordEntries.date})::int`, kind: recordEntries.kind, cents: sql<number>`coalesce(sum(${recordEntries.amountCents}),0)::bigint` })
      .from(recordEntries)
      .where(and(range, inArray(recordEntries.status, ['logged', 'review'])))
      .groupBy(recordEntries.currency, sql`2`, recordEntries.kind),
    ctx.tx
      .select({ status: recordEntries.status, n: sql<number>`count(*)::int`, noFile: sql<number>`count(*) filter (where ${recordEntries.fileId} is null)::int` })
      .from(recordEntries)
      .where(or(range, isNull(recordEntries.date)))
      .groupBy(recordEntries.status),
  ]);
  const byCur = new Map<string, YearSummary['currencies'][number]>();
  const cur = (c: string) => {
    let v = byCur.get(c);
    if (!v) byCur.set(c, (v = { currency: c, outCents: 0, inCents: 0, refundCents: 0, taxCents: 0, feeCents: 0, byCategory: [], byMonth: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, outCents: 0, inCents: 0 })) }));
    return v;
  };
  for (const r of cats) {
    const v = cur(r.currency);
    const c = Number(r.cents);
    if (r.kind === 'expense') v.outCents += c;
    else if (r.kind === 'income') v.inCents += c;
    else v.refundCents += c;
    if (r.kind === 'expense') v.taxCents += Number(r.tax);
    v.feeCents += Number(r.fee);
    v.byCategory.push({ category: r.category, kind: r.kind, cents: c, count: r.n });
  }
  for (const r of months) {
    const m = cur(r.currency).byMonth[r.month - 1];
    if (!m) continue;
    if (r.kind === 'income') m.inCents += Number(r.cents);
    else if (r.kind === 'expense') m.outCents += Number(r.cents);
  }
  for (const v of byCur.values()) v.byCategory.sort((a, b) => b.cents - a.cents);
  const count = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  return {
    year,
    currencies: [...byCur.values()].sort((a, b) => b.outCents + b.inCents - (a.outCents + a.inCents)),
    counts: { logged: count('logged'), review: count('review'), processing: count('processing'), failed: count('failed'), withoutFile: counts.reduce((s, c) => s + c.noFile, 0) },
  };
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Everything for a year, one row per entry, for an accountant or tax software. */
export async function exportCsv(ctx: ServiceContext, year: number) {
  ctx.assert(READ);
  const rows = await ctx.tx
    .select()
    .from(recordEntries)
    .where(sql`${recordEntries.date} >= ${`${year}-01-01`}::date and ${recordEntries.date} < ${`${year + 1}-01-01`}::date and ${recordEntries.status} in ('logged','review')`)
    .orderBy(asc(recordEntries.date), asc(recordEntries.createdAt));
  const head = ['Date', 'Type', 'Payee / payer', 'Description', 'Category', 'Amount', 'Currency', 'Tax included', 'Fee', 'Payment method', 'Reference', 'Source', 'Status', 'Notes', 'Record ID'];
  const lines = [head.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.date,
        KIND_LABEL[r.kind],
        r.payee,
        r.description,
        r.category ? CATEGORY_LABEL[r.category] : '',
        r.amountCents == null ? '' : (r.amountCents / 100).toFixed(2),
        r.currency,
        r.taxCents == null ? '' : (r.taxCents / 100).toFixed(2),
        r.feeCents == null ? '' : (r.feeCents / 100).toFixed(2),
        r.paymentMethod,
        r.reference ?? r.externalId,
        SOURCE_LABEL[r.source],
        r.status === 'logged' ? 'Logged' : 'Needs a check',
        r.notes,
        r.id,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  await ctx.audit({ action: 'record.exported', module: 'records', targetType: 'record', targetLabel: `Records ${year}`, after: { year, rows: rows.length }, readPermission: READ });
  return `﻿${lines.join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------ PayPal --- */

export async function paypalConnected(ctx: ServiceContext) {
  return Boolean(await getCredentialHandle(ctx, 'paypal'));
}

export async function syncState(ctx: ServiceContext) {
  const [s] = await ctx.tx.select().from(recordSync).limit(1);
  return s ?? null;
}

async function ensureSyncRow(ctx: ServiceContext) {
  await ctx.tx.insert(recordSync).values({}).onConflictDoNothing();
  return (await syncState(ctx))!;
}

export const SyncSettings = z.object({ includeIncoming: z.boolean(), autoSync: z.boolean(), startFrom: dateStr.nullable() }).partial();

export async function updateSyncSettings(ctx: ServiceContext, patch: z.infer<typeof SyncSettings>) {
  ctx.assert(WRITE);
  const row = await ensureSyncRow(ctx);
  // Moving the start earlier makes the next sync read back to it.
  const reset = patch.startFrom !== undefined && patch.startFrom !== row.startFrom ? { syncedThrough: null } : {};
  const [after] = await ctx.tx.update(recordSync).set({ ...patch, ...reset }).where(eq(recordSync.id, row.id)).returning();
  await ctx.audit({ action: 'record.paypal_settings', module: 'records', targetType: 'record', targetLabel: 'PayPal sync', after: patch, readPermission: READ });
  return after;
}

export async function requestSync(ctx: ServiceContext) {
  ctx.assert(WRITE);
  if (!(await paypalConnected(ctx))) throw new ValidationError('Connect PayPal under Settings → Integrations first');
  await ensureSyncRow(ctx);
  enqueueAfterCommit(ctx, 'records.paypal-sync', { requestedBy: ctx.actor.id }, { jobId: `paypal-sync-${ctx.orgId}-${Math.floor(Date.now() / 30_000)}` });
  return { queued: true };
}

/** How far a sync reads: from 10 days before the last one (PayPal fills in late), or the chosen start. */
export function syncRange(state: { syncedThrough: Date | null; startFrom: string | null } | null, now = new Date()) {
  const firstStart = state?.startFrom ? new Date(`${state.startFrom}T00:00:00Z`) : new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const start = state?.syncedThrough ? new Date(Math.max(firstStart.getTime(), state.syncedThrough.getTime() - 10 * 86400_000)) : firstStart;
  // PayPal keeps three years of history.
  const floor = new Date(now.getTime() - 3 * 365 * 86400_000);
  return { start: start < floor ? floor : start, end: now };
}

/** Network contact type → category for a payment to them. */
const CONTACT_CATEGORY: Record<string, Category> = { editor: 'editing', creator: 'promotion', curator: 'promotion', press: 'promotion', other: 'contractors' };

function paypalMarkdown(tx: PayPalTx, kind: EntryKind, payee: string | null) {
  const amount = (Math.abs(tx.amountCents) / 100).toFixed(2);
  const rows: Array<[string, string | null]> = [
    ['Date', tx.occurredAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')],
    ['Type', KIND_LABEL[kind]],
    [kind === 'income' ? 'From' : 'To', payee],
    ['Email', tx.counterpartyEmail],
    ['Amount', `${amount} ${tx.currency}`],
    ['PayPal fee', tx.feeCents ? `${(tx.feeCents / 100).toFixed(2)} ${tx.currency}` : null],
    ['Subject', tx.subject],
    ['Note', tx.note],
    ['Items', tx.items.length ? tx.items.join('; ') : null],
    ['Invoice', tx.invoiceId],
    ['PayPal transaction ID', tx.id],
    ['PayPal event code', tx.eventCode],
  ];
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return `# PayPal ${kind === 'income' ? 'payment received' : kind === 'refund' ? 'refund' : 'payment'}\n\n| | |\n|---|---|\n${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `| ${k} | ${esc(v!)} |`)
    .join('\n')}\n\nLogged automatically from PayPal by Label Console.\n`;
}

/**
 * Turn PayPal transactions into records. New ones get a record file in their
 * date folder; ones already logged are left as they are (people may have
 * edited them). Returns the ids that still need a category.
 */
export async function importPayPal(ctx: ServiceContext, txs: PayPalTx[], opts: { includeIncoming: boolean }) {
  const tz = await orgTimeZone(ctx);
  const wanted = txs.map((tx) => ({ tx, kind: classify(tx) })).filter((x): x is { tx: PayPalTx; kind: EntryKind } => x.kind !== null && (opts.includeIncoming || x.kind !== 'income'));
  if (wanted.length === 0) return { added: 0, uncategorised: [] as string[] };
  const ids = [...new Set(wanted.map((w) => w.tx.id))];
  const existing = new Set<string>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await ctx.tx.select({ externalId: recordEntries.externalId }).from(recordEntries).where(and(eq(recordEntries.source, 'paypal'), inArray(recordEntries.externalId, ids.slice(i, i + 1000))));
    for (const r of rows) existing.add(r.externalId!);
  }
  // Records logged before PayPal had their note (or before notes were kept) pick it up; a note someone typed is never replaced.
  for (const { tx } of wanted) {
    if (!tx.note || !existing.has(tx.id)) continue;
    await ctx.tx.update(recordEntries).set({ notes: tx.note.slice(0, 2000) }).where(and(eq(recordEntries.source, 'paypal'), eq(recordEntries.externalId, tx.id), isNull(recordEntries.notes)));
  }
  const emails = [...new Set(wanted.map((w) => w.tx.counterpartyEmail).filter((e): e is string => Boolean(e)))];
  const people = emails.length
    ? await ctx.tx.select({ id: contacts.id, name: contacts.name, type: contacts.type, email: contacts.email, payoutEmail: contacts.payoutEmail }).from(contacts).where(or(inArray(sql`lower(${contacts.email})`, emails), inArray(sql`lower(${contacts.payoutEmail})`, emails)))
    : [];
  const byEmail = new Map<string, (typeof people)[number]>();
  for (const p of people) {
    if (p.payoutEmail) byEmail.set(p.payoutEmail.toLowerCase(), p);
    if (p.email && !byEmail.has(p.email.toLowerCase())) byEmail.set(p.email.toLowerCase(), p);
  }

  let added = 0;
  const uncategorised: string[] = [];
  const seen = new Set<string>();
  for (const { tx, kind } of wanted) {
    if (existing.has(tx.id) || seen.has(tx.id)) continue;
    seen.add(tx.id);
    const date = localDate(tx.occurredAt, tz);
    const contact = tx.counterpartyEmail ? byEmail.get(tx.counterpartyEmail) : undefined;
    const payee = contact?.name ?? tx.counterpartyName ?? tx.counterpartyEmail;
    const category: Category | null = kind === 'expense' && contact ? CONTACT_CATEGORY[contact.type] ?? 'contractors' : null;
    const description = tx.subject ?? (tx.items.length ? tx.items.slice(0, 3).join(', ') : null) ?? tx.note;
    const [row] = await ctx.tx
      .insert(recordEntries)
      .values({
        source: 'paypal',
        status: category ? 'logged' : 'review',
        kind,
        date,
        payee: payee?.slice(0, 200) ?? null,
        description: description?.slice(0, 500) ?? null,
        amountCents: Math.abs(tx.amountCents),
        currency: tx.currency,
        feeCents: tx.feeCents,
        category,
        paymentMethod: 'PayPal',
        reference: tx.invoiceId?.slice(0, 100) ?? null,
        externalId: tx.id,
        contactId: contact?.id ?? null,
        counterpartyEmail: tx.counterpartyEmail,
        // The message written with the payment, sent or received, kept word for word.
        notes: tx.note?.slice(0, 2000) ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) continue;
    added++;
    if (!category) uncategorised.push(row.id);
    const folder = await ensureFolderPath(ctx, folderPathFor(date));
    const file = await storeFile(ctx, { name: fileNameFor(row, 'md'), mime: 'text/markdown', body: Buffer.from(paypalMarkdown(tx, kind, payee), 'utf8'), folderId: folder.id, confidential: true });
    await ctx.tx.update(recordEntries).set({ fileId: file.id }).where(eq(recordEntries.id, row.id));
  }
  return { added, uncategorised };
}

/** Entries waiting for a category, in the shape the categoriser reads. */
export async function uncategorisedBatch(ctx: ServiceContext, ids: string[]) {
  if (ids.length === 0) return [];
  return ctx.tx
    .select({ id: recordEntries.id, kind: recordEntries.kind, payee: recordEntries.payee, description: recordEntries.description, notes: recordEntries.notes, amountCents: recordEntries.amountCents, currency: recordEntries.currency })
    .from(recordEntries)
    .where(and(inArray(recordEntries.id, ids), isNull(recordEntries.category)));
}

export async function applyCategories(ctx: ServiceContext, items: Array<{ id: string; category: Category; description: string | null }>) {
  for (const it of items) {
    const [e] = await ctx.tx.select().from(recordEntries).where(and(eq(recordEntries.id, it.id), isNull(recordEntries.category)));
    if (!e) continue;
    // "other" means the model couldn't tell: leave it for a person to check.
    const description = e.description ?? it.description?.slice(0, 500) ?? null;
    await ctx.tx.update(recordEntries).set({ category: it.category, description, status: it.category === 'other' ? 'review' : 'logged' }).where(eq(recordEntries.id, e.id));
  }
}

export async function recordSyncResult(ctx: ServiceContext, result: { through?: Date; added?: number; error?: string | null }) {
  const row = await ensureSyncRow(ctx);
  await ctx.tx
    .update(recordSync)
    .set({ lastRunAt: new Date(), lastError: result.error ?? null, ...(result.through ? { syncedThrough: result.through } : {}), ...(result.added !== undefined ? { lastAdded: result.added } : {}) })
    .where(eq(recordSync.id, row.id));
}

export async function reviewCount(ctx: ServiceContext) {
  const [r] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(recordEntries).where(inArray(recordEntries.status, ['review', 'failed']));
  return r?.n ?? 0;
}
