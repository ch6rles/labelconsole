import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import '../../test/modules';
import { closeDb } from '@labelconsole/core/db/client';
import { ForbiddenError, ValidationError } from '@labelconsole/core/errors';
import type { LlmProvider } from '@labelconsole/core/llm';
import { DEFAULT_MODEL } from '@labelconsole/core/llm-models';
import { closeQueues } from '@labelconsole/core/queue';
import { closeRedis } from '@labelconsole/core/redis';
import { setLlmProviderFactory } from '@labelconsole/core/usage';
import { putCredential } from '@labelconsole/core/vault';
import { files, folders } from '@labelconsole/drive/schema';
import { contacts } from '@labelconsole/network/schema';
import { addMember, makeOrg, runJob, type TestOrg } from '../../test/helpers';
import { CATEGORISE_SYSTEM, type ReceiptRead } from './extract';
import { jobs } from './jobs';
import { setPayPalClientFactory, type PayPalTx } from './paypal';
import { recordEntries } from './schema';
import * as svc from './service';

process.env.LC_ALLOW_DECRYPT = '1';

afterAll(async () => {
  setLlmProviderFactory(null);
  setPayPalClientFactory(null);
  await closeQueues();
  await closeDb();
  await closeRedis();
});
afterEach(() => {
  setLlmProviderFactory(null);
  setPayPalClientFactory(null);
});

const USAGE = { inputTokens: 1500, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, webSearchRequests: 0 };

const READ: ReceiptRead = {
  isFinancialRecord: true,
  documentType: 'PayPal payment screenshot',
  kind: 'expense',
  date: '2026-03-14',
  payee: 'Jules Park',
  description: 'Edit of the Slow Dissolve teaser',
  total: 150,
  currency: 'usd',
  tax: null,
  category: 'editing',
  paymentMethod: 'PayPal',
  reference: '8XY12345',
  lineItems: [{ description: 'Teaser edit', amount: 150 }],
  confidence: 'high',
  issues: null,
};

/** A scripted model: receipts get `read`, PayPal batches get `categorise`. */
function stub(read: Partial<ReceiptRead> = {}, categorise: (ids: string[]) => Array<{ id: string; category: string; description: string | null }> = () => []) {
  const calls: Array<{ system: string; content: unknown[] }> = [];
  const provider = {
    id: 'stub',
    chat: async () => {
      throw new Error('not used');
    },
    extract: async (req: { system: string; content: unknown[] }) => {
      calls.push({ system: req.system, content: req.content });
      if (req.system === CATEGORISE_SYSTEM) {
        const ids = String((req.content[0] as { text: string }).text)
          .split('\n')
          .map((l) => JSON.parse(l).id as string);
        return { data: { items: categorise(ids) }, usage: USAGE, model: DEFAULT_MODEL };
      }
      return { data: { ...READ, ...read }, usage: USAGE, model: DEFAULT_MODEL };
    },
  } as unknown as LlmProvider;
  setLlmProviderFactory(async () => provider);
  return calls;
}

const png = () => sharp({ create: { width: 40, height: 60, channels: 3, background: '#ffffff' } }).png().toBuffer();

/** "Tax Records/2026/03 March/14" for a file's folder. */
async function folderPath(org: TestOrg, fileId: string) {
  return org.as(async (ctx) => {
    const [f] = await ctx.tx.select().from(files).where(eq(files.id, fileId));
    const names: string[] = [];
    let id = f.folderId;
    while (id) {
      const [folder] = await ctx.tx.select().from(folders).where(eq(folders.id, id));
      names.unshift(folder.name);
      id = folder.parentId;
    }
    return { path: names.join('/'), name: f.name, confidential: f.confidential, deleted: Boolean(f.deletedAt) };
  });
}

async function upload(org: Pick<TestOrg, 'as'>, name = 'IMG_2041.png', note?: string) {
  const body = await png();
  return org.as((ctx) => svc.uploadReceipt(ctx, { name, mime: 'image/png', body }, { note }));
}

describe('records: receipts read by Claude', () => {
  it('reads an upload, logs it and files it by year, month and day', async () => {
    const a = await makeOrg();
    const calls = stub();
    const entry = await upload(a, 'IMG_2041.png', 'paid Jules for the teaser');
    expect(entry.status).toBe('processing');
    expect((await folderPath(a, entry.fileId!)).path).toBe('Tax Records/Inbox');

    await runJob(jobs, 'records.read', a.org.id, { entryId: entry.id });
    const { entry: e } = await a.as((ctx) => svc.getEntry(ctx, entry.id));
    expect(e).toMatchObject({ status: 'logged', kind: 'expense', date: '2026-03-14', payee: 'Jules Park', amountCents: 15000, currency: 'USD', category: 'editing', reference: '8XY12345' });
    expect(e.readOut?.confidence).toBe('high');

    const where = await folderPath(a, entry.fileId!);
    expect(where).toMatchObject({ path: 'Tax Records/2026/03 March/14', name: '2026-03-14 Jules Park 150.00 USD.png', confidential: true });

    // The image went to Claude as an image, with the uploader's note beside it.
    expect((calls[0].content[0] as { type: string }).type).toBe('image');
    expect(JSON.stringify(calls[0].content[1])).toContain('paid Jules for the teaser');
  });

  it('marks unsure reads for a check, and a confirm logs them', async () => {
    const a = await makeOrg();
    stub({ confidence: 'medium', issues: 'The total is partly cut off', date: '2026-07-02', payee: 'Guitar Center', total: 89.99, category: 'equipment' });
    const entry = await upload(a);
    await runJob(jobs, 'records.read', a.org.id, { entryId: entry.id });
    let e = (await a.as((ctx) => svc.getEntry(ctx, entry.id))).entry;
    expect(e.status).toBe('review');
    expect(e.readOut?.issues).toContain('cut off');
    expect((await a.as((ctx) => svc.listEntries(ctx, { status: 'review' }))).map((x) => x.id)).toContain(entry.id);

    // Correcting the date moves the file to the new day's folder.
    await a.as((ctx) => svc.updateEntry(ctx, entry.id, { date: '2026-07-03', amountCents: 9999 }));
    expect((await folderPath(a, entry.fileId!)).path).toBe('Tax Records/2026/07 July/03');
    e = await a.as((ctx) => svc.confirmEntry(ctx, entry.id));
    expect(e.status).toBe('logged');
    expect(e.confirmedBy).toBe(a.user.id);
  });

  it('flags something that is not a receipt, and keeps undated files in the Inbox', async () => {
    const a = await makeOrg();
    stub({ isFinancialRecord: false, date: null, total: null, payee: null, confidence: 'low', category: 'other' });
    const entry = await upload(a, 'cat.png');
    await runJob(jobs, 'records.read', a.org.id, { entryId: entry.id });
    const e = (await a.as((ctx) => svc.getEntry(ctx, entry.id))).entry;
    expect(e.status).toBe('review');
    expect(e.readOut?.issues).toMatch(/doesn’t look like a receipt/);
    expect((await folderPath(a, entry.fileId!)).path).toBe('Tax Records/Inbox');
    await expect(a.as((ctx) => svc.confirmEntry(ctx, entry.id))).rejects.toThrow(ValidationError);
  });

  it('records a failed read so it can be read again', async () => {
    const a = await makeOrg();
    setLlmProviderFactory(async () => ({ id: 'stub', chat: async () => { throw new Error('x'); }, extract: async () => { throw new Error('The model declined to process this document'); } }) as unknown as LlmProvider);
    const entry = await upload(a);
    await runJob(jobs, 'records.read', a.org.id, { entryId: entry.id });
    const e = (await a.as((ctx) => svc.getEntry(ctx, entry.id))).entry;
    expect(e.status).toBe('failed');
    expect(e.error).toContain('declined');
    await a.as((ctx) => svc.rereadEntry(ctx, entry.id));
    stub();
    await runJob(jobs, 'records.read', a.org.id, { entryId: entry.id });
    expect((await a.as((ctx) => svc.getEntry(ctx, entry.id))).entry.status).toBe('logged');
  });

  it('refuses files it cannot read', async () => {
    const a = await makeOrg();
    await expect(a.as((ctx) => svc.uploadReceipt(ctx, { name: 'IMG_1.HEIC', mime: 'image/heic', body: Buffer.from('xxxx') }))).rejects.toThrow(/HEIC/);
    await expect(a.as((ctx) => svc.uploadReceipt(ctx, { name: 'notes.txt', mime: 'text/plain', body: Buffer.from('hello') }))).rejects.toThrow(/photo or screenshot/);
    // A file claiming to be a PNG that isn't is refused by Drive's own checks.
    await expect(a.as((ctx) => svc.uploadReceipt(ctx, { name: 'fake.png', mime: 'image/png', body: Buffer.from('not really a png at all') }))).rejects.toThrow(ValidationError);
    expect(await a.as((ctx) => ctx.tx.select().from(recordEntries))).toHaveLength(0);
  });

  it('keeps tax records to people with the records permissions', async () => {
    const a = await makeOrg();
    stub();
    const entry = await upload(a);
    const marketing = await addMember(a, 'marketing');
    const finance = await addMember(a, 'finance');
    const manager = await addMember(a, 'manager');
    await expect(marketing.as((ctx) => svc.listEntries(ctx))).rejects.toThrow(ForbiddenError);
    await expect(manager.as((ctx) => svc.getEntry(ctx, entry.id))).rejects.toThrow(ForbiddenError);
    expect((await finance.as((ctx) => svc.listEntries(ctx))).map((e) => e.id)).toEqual([entry.id]);
    // Finance can upload, but can't delete Drive files: deleting the record keeps the receipt.
    const own = await upload(finance);
    const res = await finance.as((ctx) => svc.deleteEntry(ctx, own.id));
    expect(res.fileKept).toBe(true);
    expect((await folderPath(a, own.fileId!)).deleted).toBe(false);
    // The owner's delete takes the file with it.
    expect((await a.as((ctx) => svc.deleteEntry(ctx, entry.id))).fileKept).toBe(false);
    expect((await folderPath(a, entry.fileId!)).deleted).toBe(true);
  });
});

describe('records: typed in, totals and export', () => {
  it('sums a year by category and exports a safe CSV', async () => {
    const a = await makeOrg();
    await a.as(async (ctx) => {
      await svc.createEntry(ctx, { date: '2026-02-01', payee: 'DistroKid', amountCents: 2499, category: 'distribution', currency: 'usd' });
      await svc.createEntry(ctx, { date: '2026-02-10', payee: '=HYPERLINK("http://x")', amountCents: 5000, category: 'promotion', taxCents: 400 });
      await svc.createEntry(ctx, { date: '2026-03-01', payee: 'Bandcamp', kind: 'income', amountCents: 12000, category: 'sales' });
      await svc.createEntry(ctx, { date: '2025-12-31', payee: 'Last year', amountCents: 100, category: 'other' });
      await svc.createEntry(ctx, { date: '2026-04-01', payee: 'Studio Lisboa', amountCents: 30000, currency: 'EUR', category: 'studio' });
    });
    const s = await a.as((ctx) => svc.yearSummary(ctx, 2026));
    const usd = s.currencies.find((c) => c.currency === 'USD')!;
    expect(usd).toMatchObject({ outCents: 7499, inCents: 12000, taxCents: 400 });
    expect(usd.byMonth[1].outCents).toBe(7499);
    expect(s.currencies.find((c) => c.currency === 'EUR')!.outCents).toBe(30000);
    expect(s.counts.logged).toBe(4);

    const csv = await a.as((ctx) => svc.exportCsv(ctx, 2026));
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('2026-02-01,Money out,DistroKid');
    expect(lines[2]).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).not.toContain('Last year');
  });
});

const tx = (over: Partial<PayPalTx>): PayPalTx => ({
  id: 'TX1',
  occurredAt: '2026-05-04T18:30:00.000Z',
  date: '2026-05-04',
  eventCode: 'T0000',
  status: 'S',
  amountCents: -20000,
  currency: 'USD',
  feeCents: null,
  counterpartyName: 'Jules Park',
  counterpartyEmail: 'jules@example.test',
  subject: null,
  note: 'Teaser edit',
  invoiceId: null,
  items: [],
  ...over,
});

describe('records: PayPal', () => {
  async function connected() {
    const a = await makeOrg();
    await a.as((ctx) => putCredential(ctx, { provider: 'paypal', label: 'Label PayPal', secret: { clientId: 'id', clientSecret: 'secret' } }));
    return a;
  }

  it('logs payments to editors and purchases, files a record for each, and never duplicates', async () => {
    const a = await connected();
    await a.as((ctx) => ctx.tx.insert(contacts).values({ name: 'Jules Park (editor)', type: 'editor', payoutEmail: 'Jules@Example.test' }));
    const seen: Array<[Date, Date]> = [];
    const txs = [
      tx({}),
      tx({ id: 'TX2', eventCode: 'T0006', amountCents: -1999, counterpartyName: 'Splice', counterpartyEmail: 'billing@splice.test', note: null, items: ['Splice Sounds monthly'], feeCents: null }),
      tx({ id: 'TX3', eventCode: 'T0000', amountCents: 4500, counterpartyName: 'A Fan', counterpartyEmail: 'fan@example.test', note: 'for the vinyl', feeCents: 160 }),
      tx({ id: 'TX4', eventCode: 'T0400', amountCents: -100000, counterpartyName: null, counterpartyEmail: null }),
      tx({ id: 'TX5', eventCode: 'T0000', status: 'D', amountCents: -500 }),
    ];
    setPayPalClientFactory((secret) => {
      expect(secret).toMatchObject({ clientId: 'id', clientSecret: 'secret' });
      return { transactions: async (start, end) => (seen.push([start, end]), txs) };
    });
    const calls = stub({}, (ids) => ids.map((id) => ({ id, category: 'software', description: 'Sample subscription' })));

    await runJob(jobs, 'records.paypal-sync', a.org.id, { requestedBy: a.user.id });
    const rows = await a.as((ctx) => svc.listEntries(ctx, { source: 'paypal' }));
    expect(rows).toHaveLength(3);
    const by = Object.fromEntries(rows.map((r) => [r.externalId, r]));
    expect(by.TX1).toMatchObject({ kind: 'expense', status: 'logged', category: 'editing', payee: 'Jules Park (editor)', amountCents: 20000, date: '2026-05-04', notes: 'Teaser edit' });
    expect(by.TX1.contactId).toBeTruthy();
    expect(by.TX2).toMatchObject({ category: 'software', status: 'logged', description: 'Splice Sounds monthly' });
    // The note written with money received is kept too.
    expect(by.TX3).toMatchObject({ kind: 'income', amountCents: 4500, feeCents: 160, notes: 'for the vinyl', description: 'for the vinyl' });
    // Only the ones the rules couldn't place went to Claude.
    expect(calls).toHaveLength(1);
    const sent = String((calls[0].content[0] as { text: string }).text);
    expect(sent).toContain(by.TX2.id);
    expect(sent).not.toContain(by.TX1.id);

    const where = await folderPath(a, by.TX1.fileId!);
    expect(where).toMatchObject({ path: 'Tax Records/2026/05 May/04', name: '2026-05-04 PayPal Jules Park (editor) 200.00 USD.md', confidential: true });

    // The first sync starts on January 1; a second re-reads the last days and adds nothing.
    expect(seen[0][0].toISOString().slice(5, 10)).toBe('01-01');
    await runJob(jobs, 'records.paypal-sync', a.org.id, {});
    expect(await a.as((ctx) => svc.listEntries(ctx, { source: 'paypal' }))).toHaveLength(3);
    expect(seen[1][0].getTime()).toBeGreaterThan(seen[0][0].getTime());
    const state = await a.as((ctx) => svc.syncState(ctx));
    expect(state).toMatchObject({ lastError: null, lastAdded: 0 });
  });

  it('keeps the note beside a subject, and fills in notes on records logged without one', async () => {
    const a = await connected();
    stub({}, (ids) => ids.map((id) => ({ id, category: 'software', description: null })));
    let txs = [tx({ id: 'S1', subject: 'Invoice #42 from Jules', note: 'Thanks! Final cut attached', counterpartyEmail: null }), tx({ id: 'S2', note: null, counterpartyEmail: null })];
    setPayPalClientFactory(() => ({ transactions: async () => txs }));
    await runJob(jobs, 'records.paypal-sync', a.org.id, { requestedBy: a.user.id });
    let by = Object.fromEntries((await a.as((ctx) => svc.listEntries(ctx, { source: 'paypal' }))).map((r) => [r.externalId, r]));
    expect(by.S1).toMatchObject({ description: 'Invoice #42 from Jules', notes: 'Thanks! Final cut attached' });
    expect(by.S2.notes).toBeNull();
    const md = await a.as(async (ctx) => (await ctx.tx.select().from(files).where(eq(files.id, by.S1.fileId!)))[0]);
    expect(md.name).toContain('PayPal');

    // PayPal later shows a note on S2; a note someone typed on S1 is left alone.
    await a.as((ctx) => svc.updateEntry(ctx, by.S1.id, { notes: 'My own note' }));
    txs = [tx({ id: 'S1', note: 'Thanks! Final cut attached', counterpartyEmail: null }), tx({ id: 'S2', note: 'Deposit for the music video', counterpartyEmail: null })];
    await runJob(jobs, 'records.paypal-sync', a.org.id, { requestedBy: a.user.id });
    by = Object.fromEntries((await a.as((ctx) => svc.listEntries(ctx, { source: 'paypal' }))).map((r) => [r.externalId, r]));
    expect(by.S1.notes).toBe('My own note');
    expect(by.S2.notes).toBe('Deposit for the music video');
  });

  it('can leave money received out, and reports a rejected key', async () => {
    const a = await connected();
    await a.as((ctx) => svc.updateSyncSettings(ctx, { includeIncoming: false }));
    setPayPalClientFactory(() => ({ transactions: async () => [tx({ id: 'IN', amountCents: 900 }), tx({ id: 'OUT', counterpartyEmail: null })] }));
    stub({}, (ids) => ids.map((id) => ({ id, category: 'other', description: null })));
    await runJob(jobs, 'records.paypal-sync', a.org.id, { requestedBy: a.user.id });
    const rows = await a.as((ctx) => svc.listEntries(ctx, { source: 'paypal' }));
    expect(rows.map((r) => r.externalId)).toEqual(['OUT']);
    // "other" from the model still asks a person.
    expect(rows[0].status).toBe('review');

    const { ProviderError } = await import('@labelconsole/core/errors');
    setPayPalClientFactory(() => ({ transactions: async () => { throw new ProviderError('paypal', 'PayPal rejected the client ID and secret.', { status: 401, transient: false }); } }));
    await runJob(jobs, 'records.paypal-sync', a.org.id, { requestedBy: a.user.id });
    expect((await a.as((ctx) => svc.syncState(ctx)))?.lastError).toContain('rejected');
  });

  it('skips labels without PayPal, and auto-sync can be turned off', async () => {
    const a = await makeOrg();
    expect(await runJob(jobs, 'records.paypal-sync', a.org.id, {})).toEqual({ skipped: 'PayPal is not connected' });
    await expect(a.as((ctx) => svc.requestSync(ctx))).rejects.toThrow(/Connect PayPal/);
    const b = await connected();
    await b.as((ctx) => svc.updateSyncSettings(ctx, { autoSync: false }));
    expect(await runJob(jobs, 'records.paypal-sync', b.org.id, {})).toEqual({ skipped: 'auto-sync is off' });
  });
});
