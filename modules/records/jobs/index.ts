import '../types';
import { systemDb } from '@labelconsole/core/db/client';
import { credentials, organizations } from '@labelconsole/core/db/schema';
import { ProviderError } from '@labelconsole/core/errors';
import { priceUsage } from '@labelconsole/core/llm-models';
import { enabledModuleIds } from '@labelconsole/core/modules';
import { defineJob, enqueue } from '@labelconsole/core/queue';
import { publish } from '@labelconsole/core/realtime';
import { llmConfigured, llmProviderFor, recordUsage } from '@labelconsole/core/usage';
import { readSecret } from '@labelconsole/core/vault';
import { readFileBuffer } from '@labelconsole/drive/service';
import { and, eq, isNull } from 'drizzle-orm';
import { CATEGORISE_SYSTEM, CategoriseSchema, RECEIPT_SYSTEM, ReceiptSchema } from '../extract';
import { paypalClient } from '../paypal';
import { recordEntries } from '../schema';
import * as svc from '../service';

const MAX_BYTES = 20 * 1024 * 1024;
/** Claude takes images up to about 5 MB; phone photos are shrunk well under that. */
const IMAGE_BYTES = 3.5 * 1024 * 1024;
const IMAGE_EDGE = 2400;

type ImageMedia = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** Upright and small enough to send: phone photos carry rotation in EXIF and run to 10+ MB. */
export async function prepareImage(body: Buffer, mime: string): Promise<{ data: Buffer; media: ImageMedia }> {
  try {
    const sharp = (await import('sharp')).default;
    const img = sharp(body, { failOn: 'none' });
    const meta = await img.metadata();
    const big = body.length > IMAGE_BYTES || (meta.width ?? 0) > IMAGE_EDGE || (meta.height ?? 0) > IMAGE_EDGE;
    const rotated = (meta.orientation ?? 1) > 1;
    if (!big && !rotated && mime !== 'image/gif') return { data: body, media: mime as ImageMedia };
    const data = await img.rotate().resize({ width: IMAGE_EDGE, height: IMAGE_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    return { data, media: 'image/jpeg' };
  } catch {
    return { data: body, media: mime as ImageMedia };
  }
}

export const jobs = [
  defineJob('records.read', async (job, data) => {
    const entry = await job.withOrg(async (ctx) => (await ctx.tx.select().from(recordEntries).where(eq(recordEntries.id, data.entryId)))[0]);
    if (!entry?.fileId) return { skipped: 'gone' };
    const publishDone = (status: string) => publish(job.orgId!, { type: 'records.entry.updated', data: { entryId: entry.id, status }, permission: svc.READ });
    try {
      const { file, body } = await job.withOrg((ctx) => readFileBuffer(ctx, entry.fileId!, MAX_BYTES));
      const provider = await job.withOrg((ctx) => llmProviderFor(ctx));
      let block;
      if (file.mime === 'application/pdf') {
        block = { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: body.toString('base64') } };
      } else if (/^image\/(png|jpeg|webp|gif)$/.test(file.mime)) {
        const img = await prepareImage(body, file.mime);
        block = { type: 'image' as const, source: { type: 'base64' as const, media_type: img.media, data: img.data.toString('base64') } };
      } else {
        throw new Error('Only photos, screenshots and PDFs can be read');
      }
      const hint = entry.notes ? `The person who uploaded it added: "${entry.notes}"\n\n` : '';
      const { data: read, usage, model } = await provider.extract({
        system: RECEIPT_SYSTEM,
        content: [block, { type: 'text', text: `${hint}Log this for the label's tax records.` }],
        schema: ReceiptSchema,
        maxTokens: 4000,
      });
      const after = await job.withOrg(async (ctx) => {
        await recordUsage(ctx, 'llm_cost_usd', priceUsage(model, usage));
        return svc.applyRead(ctx, entry.id, read, model);
      });
      await publishDone(after.status);
      return { status: after.status, date: after.date };
    } catch (err) {
      const transient = (err as { transient?: boolean }).transient;
      const last = job.job.attemptsMade + 1 >= (job.job.opts.attempts ?? 1);
      if (transient && !last) throw err;
      await job.withOrg((ctx) => svc.markReadFailed(ctx, entry.id, (err as Error).message));
      await publishDone('failed');
      if (transient) throw err;
      return { failed: (err as Error).message };
    }
  }),

  /** Every few hours: a sync for each label that has PayPal connected, Records on and auto-sync left on. */
  defineJob('records.paypal-fanout', async () => {
    const orgs = await systemDb().select({ id: organizations.id, plan: organizations.plan }).from(organizations);
    const connected = new Set((await systemDb().select({ orgId: credentials.orgId }).from(credentials).where(and(eq(credentials.provider, 'paypal'), isNull(credentials.revokedAt)))).map((r) => r.orgId));
    let queued = 0;
    for (const o of orgs) {
      if (!connected.has(o.id)) continue;
      if (!(await enabledModuleIds(systemDb(), o)).has('records')) continue;
      await enqueue('records.paypal-sync', o.id, {}, { jobId: `paypal-sync-${o.id}-${Math.floor(Date.now() / 3_600_000)}` });
      queued++;
    }
    return { queued };
  }),

  defineJob('records.paypal-sync', async (job, data) => {
    const state = await job.withOrg((ctx) => svc.syncState(ctx));
    if (!data.requestedBy && state && !state.autoSync) return { skipped: 'auto-sync is off' };
    const cred = await job.withOrg((ctx) => readSecret(ctx, 'paypal'));
    if (!cred) return { skipped: 'PayPal is not connected' };
    const { start, end } = svc.syncRange(state);
    try {
      const txs = await paypalClient(cred.secret).transactions(start, end);
      const { added, uncategorised } = await job.withOrg((ctx) => svc.importPayPal(ctx, txs, { includeIncoming: state?.includeIncoming ?? true }));
      await job.withOrg((ctx) => svc.recordSyncResult(ctx, { through: end, added, error: null }));
      // Claude sorts what the rules couldn't, in batches; without a key they wait for a person.
      if (uncategorised.length && (await job.withOrg((ctx) => llmConfigured(ctx)))) {
        for (let i = 0; i < uncategorised.length; i += 40) {
          try {
            const batch = await job.withOrg((ctx) => svc.uncategorisedBatch(ctx, uncategorised.slice(i, i + 40)));
            if (!batch.length) continue;
            const provider = await job.withOrg((ctx) => llmProviderFor(ctx));
            const lines = batch.map((b) => JSON.stringify({ id: b.id, direction: b.kind, payee: b.payee, about: b.description, note: b.notes, amount: `${((b.amountCents ?? 0) / 100).toFixed(2)} ${b.currency}` }));
            const { data: out, usage, model } = await provider.extract({ system: CATEGORISE_SYSTEM, content: [{ type: 'text', text: lines.join('\n') }], schema: CategoriseSchema, maxTokens: 4000 });
            await job.withOrg(async (ctx) => {
              await recordUsage(ctx, 'llm_cost_usd', priceUsage(model, usage));
              await svc.applyCategories(ctx, out.items);
            });
          } catch (err) {
            job.log.warn({ err }, 'categorising PayPal transactions failed; they stay marked for a check');
          }
        }
      }
      await publish(job.orgId!, { type: 'records.paypal.synced', data: { added }, permission: svc.READ });
      return { read: txs.length, added };
    } catch (err) {
      const message = err instanceof ProviderError ? err.message.replace(/^paypal: /, '') : (err as Error).message;
      await job.withOrg((ctx) => svc.recordSyncResult(ctx, { error: message.slice(0, 500) }));
      if ((err as { transient?: boolean }).transient) throw err;
      return { failed: message };
    }
  }),
];
