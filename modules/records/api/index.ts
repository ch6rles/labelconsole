import { z } from 'zod';
import { defineRoutes, route } from '@labelconsole/core/router';
import { ValidationError } from '@labelconsole/core/errors';
import * as svc from '../service';

const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export const routes = defineRoutes('records', [
  route({
    method: 'POST',
    path: '/records/upload',
    permission: svc.WRITE,
    multipart: true,
    status: 201,
    handler: async (ctx, req) => {
      const file = req.form!.get('file');
      if (!(file instanceof File)) throw new ValidationError('Attach a photo, screenshot or PDF');
      const note = req.form!.get('note');
      return svc.uploadReceipt(ctx, { name: file.name, mime: file.type, body: file.stream() }, { note: typeof note === 'string' ? note : null });
    },
  }),
  route({ method: 'GET', path: '/records/entries', permission: svc.READ, query: svc.ListQuery, handler: (ctx, req) => svc.listEntries(ctx, req.query) }),
  route({ method: 'POST', path: '/records/entries', permission: svc.WRITE, body: svc.ManualInput, status: 201, handler: (ctx, req) => svc.createEntry(ctx, req.body) }),
  route({ method: 'GET', path: '/records/entries/:id', permission: svc.READ, handler: (ctx, req) => svc.getEntry(ctx, req.params.id) }),
  route({ method: 'PATCH', path: '/records/entries/:id', permission: svc.WRITE, body: svc.EntryPatch, handler: (ctx, req) => svc.updateEntry(ctx, req.params.id, req.body) }),
  route({ method: 'POST', path: '/records/entries/:id/confirm', permission: svc.WRITE, handler: (ctx, req) => svc.confirmEntry(ctx, req.params.id) }),
  route({ method: 'POST', path: '/records/entries/:id/reread', permission: svc.WRITE, handler: (ctx, req) => svc.rereadEntry(ctx, req.params.id) }),
  route({ method: 'DELETE', path: '/records/entries/:id', permission: svc.DELETE, handler: (ctx, req) => svc.deleteEntry(ctx, req.params.id) }),
  route({ method: 'GET', path: '/records/status', permission: svc.READ, handler: (ctx) => svc.readingStatus(ctx) }),
  route({ method: 'GET', path: '/records/summary', permission: svc.READ, query: yearQuery, handler: (ctx, req) => svc.yearSummary(ctx, req.query.year) }),
  route({
    method: 'GET',
    path: '/records/export',
    permission: svc.READ,
    query: yearQuery,
    handler: async (ctx, req) =>
      new Response(await svc.exportCsv(ctx, req.query.year), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="tax-records-${req.query.year}.csv"`, 'cache-control': 'no-store' },
      }),
  }),
  route({ method: 'GET', path: '/records/paypal', permission: svc.READ, handler: async (ctx) => ({ connected: await svc.paypalConnected(ctx), state: await svc.syncState(ctx) }) }),
  route({ method: 'PATCH', path: '/records/paypal', permission: svc.WRITE, body: svc.SyncSettings, handler: (ctx, req) => svc.updateSyncSettings(ctx, req.body) }),
  route({ method: 'POST', path: '/records/paypal/sync', permission: svc.WRITE, handler: (ctx) => svc.requestSync(ctx) }),
]);
