import Link from 'next/link';
import type { PageProps } from '@labelconsole/core/web';
import { Banner, Card, DataTable, KV, LinkButton, Page, PageHeader, fmt, type Column } from '@labelconsole/ui';
import { ActionButton, ApiToggle, AutoSaveFields } from '@labelconsole/ui/client';
import { CATEGORY_LABEL, ROOT_FOLDER } from '../categories';
import type { RecordEntry } from '../schema';
import * as svc from '../service';
import { Amount, StatusChip } from './records';

/** Taxes & records → PayPal: connect the label's PayPal and choose what gets logged. */
export default async function PayPalPage({ run, session }: PageProps) {
  const can = (p: string) => session.permissions.has(p);
  const { connected, state, recent } = await run(async (ctx) => {
    const [connected, state, recent] = await Promise.all([svc.paypalConnected(ctx), svc.syncState(ctx), svc.listEntries(ctx, { source: 'paypal' })]);
    return { connected, state, recent: recent.slice(0, 25) };
  });
  const canWrite = can(svc.WRITE);
  const thisYear = new Date().getUTCFullYear();

  const columns: Column<RecordEntry>[] = [
    { key: 'date', header: 'Date', width: '110px', render: (e) => <span className="lc-mono" style={{ fontSize: 12 }}>{e.date}</span> },
    { key: 'payee', header: 'Paid to / from', width: 'minmax(200px,1.4fr)', render: (e) => <span className="lc-cell-stack"><span className="lc-cell-strong lc-ellipsis">{e.payee ?? e.counterpartyEmail ?? '—'}</span><span className="lc-cell-sub lc-ellipsis" title={e.notes ?? undefined}>{[e.description, e.notes && e.notes !== e.description ? `“${e.notes}”` : null].filter(Boolean).join(' · ')}</span></span> },
    { key: 'category', header: 'Category', width: 'minmax(150px,1fr)', render: (e) => <span style={{ fontSize: 13, color: 'var(--lc-text-2)' }}>{e.category ? CATEGORY_LABEL[e.category] : '—'}</span> },
    { key: 'amount', header: 'Amount', width: '130px', align: 'right', render: (e) => <Amount e={e} /> },
    { key: 'status', header: 'Status', width: '120px', render: (e) => <StatusChip e={e} /> },
  ];

  return (
    <Page>
      <PageHeader
        title="PayPal"
        description={`Payments you send (to editors, for purchases) and, if you like, payments you receive are logged automatically, each with a record file in Drive under ${ROOT_FOLDER} › year › month › day. Nothing is ever sent or changed in PayPal.`}
        actions={connected && canWrite && <ActionButton endpoint="/records/paypal/sync" label="Sync now" icon="sync" variant="primary" success="Syncing. New payments appear in a minute." />}
      />

      {connected && state?.lastError && (
        <Banner icon="error" warn>
          The last sync failed: {state.lastError}
        </Banner>
      )}

      <div className="lc-grid-2">
        <Card title="Connection" sub={connected ? 'Connected' : 'Not connected'}>
          {connected ? (
            <div className="lc-stack">
              <KV k="Last sync" v={state?.lastRunAt ? `${fmt.relative(state.lastRunAt)}${state.lastError ? ' (failed)' : ` · ${state.lastAdded} new`}` : 'Not yet: press Sync now'} />
              <KV k="Read up to" v={state?.syncedThrough ? fmt.date(state.syncedThrough) : '—'} divided />
              <KV k="Credentials" v={can('settings:credentials') ? <Link href="/settings/integrations">Settings → Integrations</Link> : 'Managed by an admin'} divided />
            </div>
          ) : (
            <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 8, fontSize: 14 }}>
              <li>
                Sign in at <a href="https://developer.paypal.com/dashboard/applications/live" target="_blank" rel="noreferrer">developer.paypal.com</a> with the label’s PayPal account and switch to <b>Live</b>.
              </li>
              <li>
                <b>Create App</b> (type: Merchant). Name it “Label Console”.
              </li>
              <li>
                In the app, under <b>Features</b>, tick <b>Transaction search</b> and save. PayPal can take a few hours to switch it on.
              </li>
              <li>
                Copy the <b>Client ID</b> and <b>Secret</b> into {can('settings:credentials') ? <Link href="/settings/integrations">Settings → Integrations → PayPal</Link> : 'Settings → Integrations → PayPal (ask an admin)'}.
              </li>
              <li>Come back here and press Sync now. The first sync reads from January 1.</li>
            </ol>
          )}
        </Card>

        <Card title="What gets logged" sub="Payments out are always logged">
          <div className="lc-stack">
            <KV k="Also log money received" v={<ApiToggle endpoint="/records/paypal" field="includeIncoming" on={state?.includeIncoming ?? true} disabled={!canWrite} title="Log payments received" />} />
            <KV k="Sync every few hours" v={<ApiToggle endpoint="/records/paypal" field="autoSync" on={state?.autoSync ?? true} disabled={!canWrite} title="Sync automatically" />} divided />
            {canWrite && <AutoSaveFields endpoint="/records/paypal" fields={[{ name: 'startFrom', label: 'First sync reads from', type: 'date', hint: `Default January 1, ${thisYear}. PayPal keeps three years.` }]} initial={{ startFrom: state?.startFrom ?? `${thisYear}-01-01` }} />}
            <p className="lc-muted" style={{ fontSize: 12, margin: 0 }}>
              Payments to someone in Network (matched by their email or payout email) are categorised from their type: editors as editing, creators and curators as promotion. Claude categorises the rest; anything it can’t place is marked “Check this”. Transfers to and from your bank and currency conversions are left out.
            </p>
          </div>
        </Card>
      </div>

      {recent.length > 0 && (
        <Card title="Recent PayPal records" padded={false} actions={<LinkButton href="/records?source=paypal" size="sm">All records</LinkButton>}>
          <DataTable rows={recent} rowKey={(e) => e.id} rowHref={(e) => `/records/${e.id}`} columns={columns} minWidth={720} />
        </Card>
      )}
    </Page>
  );
}
