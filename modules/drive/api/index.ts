import { Readable } from 'node:stream';
import { z } from 'zod';
import { ValidationError } from '@labelconsole/core/errors';
import { defineRoutes, route } from '@labelconsole/core/router';
import * as svc from '../service';

export const routes = defineRoutes('drive', [
  route({
    method: 'GET',
    path: '/drive/folders',
    permission: 'drive:read',
    query: z.object({ folderId: z.uuid().optional(), q: z.string().max(100).optional() }),
    handler: (ctx, req) => svc.listFolder(ctx, req.query.folderId ?? null, { q: req.query.q }),
  }),
  route({ method: 'POST', path: '/drive/folders', permission: 'drive:write', body: svc.FolderInput, handler: (ctx, req) => svc.createFolder(ctx, req.body) }),
  route({
    method: 'PATCH',
    path: '/drive/folders/:id',
    permission: 'drive:write',
    body: z
      .object({ name: svc.FolderInput.shape.name.optional(), parentId: z.uuid().nullable().optional() })
      .refine((b) => b.name !== undefined || b.parentId !== undefined, 'Give a new name or a folder to move it to'),
    handler: async (ctx, req) => {
      if (req.body.parentId !== undefined) await svc.moveFolder(ctx, req.params.id, req.body.parentId);
      return req.body.name !== undefined ? svc.renameFolder(ctx, req.params.id, req.body.name) : svc.getFolder(ctx, req.params.id);
    },
  }),
  route({ method: 'POST', path: '/drive/bulk', permission: 'drive:write', body: svc.BulkInput, handler: (ctx, req) => svc.bulkAction(ctx, req.body) }),
  route({ method: 'DELETE', path: '/drive/folders/:id', permission: 'drive:delete', handler: (ctx, req) => svc.deleteFolder(ctx, req.params.id) }),
  route({ method: 'POST', path: '/drive/folders/:id/sync', permission: 'drive:manage', handler: (ctx, req) => svc.requestSync(ctx, req.params.id) }),
  route({ method: 'GET', path: '/drive/folders/:id/permissions', permission: 'drive:read', handler: (ctx, req) => svc.listGrants(ctx, req.params.id) }),
  route({ method: 'PUT', path: '/drive/folders/:id/permissions', permission: 'drive:manage', body: svc.GrantInput, handler: (ctx, req) => svc.setGrant(ctx, req.params.id, req.body) }),
  route({ method: 'DELETE', path: '/drive/permissions/:id', permission: 'drive:manage', handler: (ctx, req) => svc.removeGrant(ctx, req.params.id) }),
  route({ method: 'POST', path: '/drive/google/connect', permission: 'drive:manage', body: svc.ConnectInput, handler: (ctx, req) => svc.connectGoogleFolder(ctx, req.body) }),

  route({
    method: 'POST',
    path: '/drive/files',
    permission: 'drive:write',
    multipart: true,
    handler: async (ctx, req) => {
      const file = req.form?.get('file');
      if (!(file instanceof File)) throw new ValidationError('Choose a file to upload');
      const folderId = (req.form?.get('folderId') as string | null) || null;
      const row = await svc.storeFile(ctx, { name: file.name, mime: file.type, body: file.stream(), folderId, confidential: req.form?.get('confidential') === 'true' });
      const entityType = req.form?.get('entityType') as string | null;
      const entityId = req.form?.get('entityId') as string | null;
      if (entityType && entityId) await svc.linkFile(ctx, row.id, entityType, entityId);
      return row;
    },
  }),
  route({
    method: 'GET',
    path: '/drive/files/:id',
    permission: 'drive:read',
    handler: async (ctx, req) => {
      const file = await svc.getFile(ctx, req.params.id);
      return { ...file, url: file.status === 'quarantined' ? null : await svc.downloadUrl(ctx, file.id, { inline: true }) };
    },
  }),
  route({
    method: 'GET',
    path: '/drive/files/:id/download',
    permission: 'drive:read',
    query: z.object({ inline: z.enum(['1', '0']).optional() }),
    handler: async (ctx, req) => Response.redirect(await svc.downloadUrl(ctx, req.params.id, { inline: req.query.inline === '1' }), 302),
  }),
  route({ method: 'GET', path: '/drive/files/:id/preview', permission: 'drive:read', handler: (ctx, req) => svc.previewFile(ctx, req.params.id) }),
  route({ method: 'GET', path: '/drive/files/:id/siblings', permission: 'drive:read', handler: (ctx, req) => svc.siblings(ctx, req.params.id) }),
  route({
    method: 'GET',
    path: '/drive/files/:id/content',
    permission: 'drive:read',
    query: z.object({ download: z.enum(['1', '0']).optional() }),
    handler: async (ctx, req) => {
      const c = await svc.fileContent(ctx, req.params.id, req.request.headers.get('range'));
      if (c.unsatisfiable) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${c.file.size}` } });
      const length = c.range ? c.range.end - c.range.start + 1 : c.file.size;
      return new Response(Readable.toWeb(c.stream) as ReadableStream, {
        status: c.range ? 206 : 200,
        headers: {
          'content-type': svc.servedType(c.file),
          'content-length': String(length),
          'accept-ranges': 'bytes',
          ...(c.range ? { 'content-range': `bytes ${c.range.start}-${c.range.end}/${c.file.size}` } : {}),
          'content-disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(c.file.name)}`,
          // Whatever the file holds, opened directly it is a sandboxed document that runs no scripts.
          'content-security-policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; font-src 'self'",
          'x-content-type-options': 'nosniff',
          'cross-origin-resource-policy': 'same-origin',
          'cache-control': c.file.confidential ? 'private, no-store' : 'private, max-age=300',
        },
      });
    },
  }),
  route({ method: 'PATCH', path: '/drive/files/:id', permission: 'drive:write', body: svc.FilePatch, handler: (ctx, req) => svc.updateFile(ctx, req.params.id, req.body) }),
  route({ method: 'DELETE', path: '/drive/files/:id', permission: 'drive:delete', handler: (ctx, req) => svc.deleteFile(ctx, req.params.id) }),
  route({
    method: 'POST',
    path: '/drive/files/:id/links',
    permission: 'drive:write',
    body: z.object({ entityType: z.string().min(1).max(40), entityId: z.uuid() }),
    handler: (ctx, req) => svc.linkFile(ctx, req.params.id, req.body.entityType, req.body.entityId),
  }),
  route({
    method: 'DELETE',
    path: '/drive/files/:id/links/:entityType/:entityId',
    permission: 'drive:write',
    handler: (ctx, req) => svc.unlinkFile(ctx, req.params.id, req.params.entityType, req.params.entityId),
  }),
]);
