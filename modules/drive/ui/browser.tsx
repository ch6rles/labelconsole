import Link from 'next/link';
import { ROLE_LABELS, BUILT_IN_ROLES } from '@labelconsole/core/permissions';
import { getCredentialHandle } from '@labelconsole/core/vault';
import type { PageProps } from '@labelconsole/core/web';
import { Chip, EmptyState, Icon, KV, Page, PageHeader, SectionLabel, Summary, fmt } from '@labelconsole/ui';
import { ActionButton, Drawer, DrawerClose, FormModal, SearchInput, UploadZone } from '@labelconsole/ui/client';
import { KIND_ICON, KIND_LABEL, fileKind } from '../kinds';
import * as svc from '../service';
import { DriveBrowser } from './items';
import { FileViewer } from './viewer';

const ICON = (f: { name: string; mime: string }) => KIND_ICON[fileKind(f.name, f.mime)];

export default async function DrivePage({ run, session, searchParams }: PageProps) {
  const folderId = searchParams.folder ?? null;
  const data = await run(async (ctx) => {
    const listing = await svc.listFolder(ctx, folderId, { q: searchParams.q });
    const thumbs = Object.fromEntries(
      await Promise.all(listing.files.filter((f) => f.mime.startsWith('image/') && f.status === 'ready').slice(0, 60).map(async (f) => [f.id, await svc.downloadUrl(ctx, f.id, { inline: true }).catch(() => null)] as const)),
    );
    const selected = searchParams.file ? await svc.getFile(ctx, searchParams.file).catch(() => null) : null;
    const grants = listing.folder ? await svc.listGrants(ctx, listing.folder.id) : [];
    const google = Boolean(await getCredentialHandle(ctx, 'google_drive'));
    const usage = await svc.storageUsage(ctx);
    // Where a selection can be moved: only worth listing when something here can be moved.
    const targets = listing.access === 'edit' || listing.access === 'manage' ? await svc.folderOptions(ctx) : [];
    return { ...listing, thumbs, selected, grants, google, usage, targets };
  });
  const view = searchParams.view === 'list' ? 'list' : 'grid';
  // What the listing shows (folder, view, search), kept when a file is opened and closed.
  const base: Record<string, string> = { ...(folderId ? { folder: folderId } : {}), ...(view === 'list' ? { view } : {}), ...(searchParams.q ? { q: searchParams.q } : {}) };
  const here = (extra: Record<string, string> = {}) => {
    const params = new URLSearchParams({ ...base, ...extra });
    if (params.get('view') === 'grid') params.delete('view');
    return `/drive${params.size ? `?${params}` : ''}`;
  };
  const canEdit = data.access === 'edit' || data.access === 'manage';
  const canManage = session.permissions.has('drive:manage');
  // A Google Drive mirror is read-only: nothing is added to it here.
  const mirror = Boolean(data.folder?.externalProvider);

  return (
    <Page>
      <PageHeader
        title={data.folder?.name ?? 'Drive'}
        description={data.folder?.externalProvider === 'google_drive' ? `Mirrored from Google Drive${data.folder.lastSyncedAt ? ` · synced ${fmt.relative(data.folder.lastSyncedAt)}` : ' · first sync running'}` : 'Label files: audio, artwork, contracts and anything else, linked to the records they belong to.'}
        actions={
          <>
            {canEdit && !mirror && <FormModal title="New folder" trigger={{ label: 'New folder', icon: 'create_new_folder' }} endpoint="/drive/folders" extra={{ parentId: folderId }} fields={[{ name: 'name', label: 'Folder name', required: true, full: true }]} columns={1} success="Folder created" />}
            {canManage && data.google && !folderId && (
              <FormModal title="Mirror a Google Drive folder" description="Paste the folder link or ID. Files are copied in read-only and refreshed every 30 minutes." trigger={{ label: 'Connect Google Drive folder', icon: 'add_to_drive' }} endpoint="/drive/google/connect" fields={[{ name: 'name', label: 'Name in Label Console', required: true }, { name: 'externalId', label: 'Google Drive folder link or ID', required: true, full: true }]} success="Folder connected; first sync started" />
            )}
            {canManage && data.folder?.externalProvider === 'google_drive' && <ActionButton endpoint={`/drive/folders/${data.folder.id}/sync`} label="Sync now" icon="sync" success="Sync queued" />}
          </>
        }
      />
      <DriveBrowser
        folderId={folderId}
        view={view}
        query={base}
        crumbs={data.breadcrumb}
        folders={data.folders.map((f) => ({ id: f.id, name: f.name, mirror: Boolean(f.externalProvider), locked: Boolean(f.externalProvider && data.folder?.externalProvider) }))}
        files={data.files.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.size,
          createdAt: new Date(f.createdAt).toISOString(),
          confidential: f.confidential,
          icon: ICON(f),
          thumb: data.thumbs[f.id] ?? null,
          locked: Boolean(f.externalProvider),
          quarantined: f.status === 'quarantined',
        }))}
        targets={data.targets}
        can={{
          edit: canEdit,
          create: canEdit && !mirror,
          delete: canEdit && session.permissions.has('drive:delete'),
          confidential: canEdit && (session.permissions.has('documents:read_confidential') || canManage),
          topLevel: session.permissions.has('drive:write'),
        }}
        toolbarEnd={
          <span className="lc-toolbar-end lc-row" style={{ gap: 8 }}>
            <SearchInput placeholder="Search file names" width={260} />
            <Link className={`lc-tab${view === 'grid' ? ' is-active' : ''}`} href={here({ view: 'grid' })} aria-label="Grid view"><Icon name="grid_view" size={16} /></Link>
            <Link className={`lc-tab${view === 'list' ? ' is-active' : ''}`} href={here({ view: 'list' })} aria-label="List view"><Icon name="list" size={16} /></Link>
          </span>
        }
        banner={data.folder?.syncError && <div className="lc-banner is-warn"><Icon name="sync_problem" /><div>Last sync failed: {data.folder.syncError}</div></div>}
        summary={`${data.folders.length} folders · ${data.files.length} files here · ${fmt.bytes(data.usage.bytes)} used across Drive`}
        upload={canEdit && !mirror && !searchParams.q && <UploadZone endpoint="/drive/files" extra={folderId ? { folderId } : {}} />}
        empty={
          <EmptyState icon="folder_open" title={searchParams.q ? 'No files match that search' : 'This folder is empty'}>
            {canEdit && !mirror ? 'Drop files here, or right-click to create a folder.' : 'Nothing has been shared here yet.'}
          </EmptyState>
        }
      />
      {canManage && data.folder && (
        <section className="lc-card">
          <div className="lc-card-head">
            <div className="lc-card-head-text">
              <span className="lc-card-title">Folder access</span>
              <span className="lc-card-sub">{data.grants.length ? 'Only the people and roles below can open this folder and everything in it.' : 'Everyone with Drive access can open this folder. Add a grant to restrict it.'}</span>
            </div>
            <FormModal
              title="Grant access"
              trigger={{ label: 'Add grant', icon: 'lock_person', size: 'sm' }}
              endpoint={`/drive/folders/${data.folder.id}/permissions`}
              method="PUT"
              initial={{ principalType: 'role', access: 'view' }}
              fields={[
                { name: 'principalType', label: 'Grant to', type: 'select', required: true, options: [{ value: 'role', label: 'A role' }, { value: 'user', label: 'A person (user id)' }] },
                { name: 'principal', label: 'Role or user id', required: true, hint: `Roles: ${BUILT_IN_ROLES.join(', ')}` },
                { name: 'access', label: 'Access', type: 'select', required: true, options: [{ value: 'view', label: 'View' }, { value: 'edit', label: 'Edit' }] },
              ]}
            />
          </div>
          {data.grants.map((g) => (
            <div key={g.id} className="lc-setting-row">
              <Icon name={g.principalType === 'role' ? 'groups' : 'person'} />
              <span style={{ flex: 1, fontSize: 14 }}>{g.principalType === 'role' ? ROLE_LABELS[g.principal as keyof typeof ROLE_LABELS] ?? g.principal : g.principal}</span>
              <Chip tone="blue">{fmt.titleCase(g.access)}</Chip>
              <ActionButton iconOnly icon="close" title="Remove grant" endpoint={`/drive/permissions/${g.id}`} method="DELETE" variant="danger" />
            </div>
          ))}
        </section>
      )}
      {data.selected && (
        <Drawer closeHref={here()} wide>
          <div className="lc-drawer-head">
            <span className="lc-cover" style={{ width: 52, height: 52 }}><Icon name={ICON(data.selected)} /></span>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="lc-drawer-title" style={{ fontSize: 18, wordBreak: 'break-word' }}>{data.selected.name}</span>
              <div className="lc-row" style={{ gap: 6 }}>
                <Chip>{KIND_LABEL[fileKind(data.selected.name, data.selected.mime)]}</Chip>
                {data.selected.confidential && <Chip tone="ink">Confidential</Chip>}
                <Chip tone={data.selected.scanStatus === 'clean' ? 'blue' : data.selected.scanStatus === 'infected' ? 'red' : 'neutral'}>Scan: {data.selected.scanStatus}</Chip>
              </div>
            </div>
            <DrawerClose closeHref={here()} />
          </div>
          <div className="lc-drawer-section">
            {data.selected.status === 'quarantined' ? (
              <span className="lc-danger-text">This file failed the virus scan and is quarantined.</span>
            ) : (
              <FileViewer key={data.selected.id} file={{ id: data.selected.id, name: data.selected.name, mime: data.selected.mime, size: data.selected.size, kind: fileKind(data.selected.name, data.selected.mime) }} compact />
            )}
          </div>
          <div className="lc-drawer-section">
            <SectionLabel>Details</SectionLabel>
            <KV k="Size" v={fmt.bytes(data.selected.size)} />
            <KV k="Uploaded" v={`${fmt.date(data.selected.createdAt)} · ${fmt.time(data.selected.createdAt)} UTC`} />
            <KV k="SHA-256" v={<span className="lc-mono" style={{ fontSize: 11 }}>{data.selected.checksum?.slice(0, 16)}…</span>} />
            {data.selected.externalProvider && <KV k="Source" v="Google Drive mirror" />}
          </div>
          <div className="lc-drawer-foot">
            {data.selected.status !== 'quarantined' && <Link className="lc-btn lc-btn--primary lc-btn--block" href={`/drive/files/${data.selected.id}`}><Icon name="open_in_full" />Open viewer</Link>}
            {data.selected.status !== 'quarantined' && <a className="lc-btn" href={`/api/v1/drive/files/${data.selected.id}/content?download=1`}><Icon name="download" />Download</a>}
            {session.permissions.has('drive:delete') && <ActionButton endpoint={`/drive/files/${data.selected.id}`} method="DELETE" label="Delete" icon="delete" confirm={`Delete ${data.selected.name}?`} redirectTo={here()} />}
          </div>
        </Drawer>
      )}
    </Page>
  );
}
