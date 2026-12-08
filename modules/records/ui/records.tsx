import Link from 'next/link';
import type { PageProps } from '@labelconsole/core/web';
import { llmConfigured } from '@labelconsole/core/usage';
import { Banner, Cover, DataTable, FilterPills, InlineNote, LinkButton, Page, PageHeader, fmt, type Column } from '@labelconsole/ui';
import { FilterSelect, FormModal, PollUntilDone, SearchInput, UploadZone } from '@labelconsole/ui/client';
import { CATEGORIES, CATEGORY_LABEL, CATEGORY_OPTIONS, MONTHS, SOURCES, ROOT_FOLDER, SOURCE_LABEL, STATUS_LABEL } from '../categories';
import type { RecordEntry } from '../schema';
import * as svc from '../service';
import { manualFields } from './fields';

export function Amount({ e }: { e: Pick<RecordEntry, 'kind' | 'amountCents' | 'currency'> }) {
  if (e.amountCents == null) return <span className="lc-muted">—</span>;
  const sign = e.kind === 'expense' ? '−' : '+';
  return (
    <span className="lc-cell-num" style={{ fontWeight: 500, color: e.kind === 'expense' ? undefined : 'var(--lc-accent)' }}>
      {sign}
      {fmt.moneyCents(e.amountCents, e.currency)}
    </span>
  );
}

export function StatusChip({ e }: { e: Pick<RecordEntry, 'status' | 'error'> }) {
  const cls = e.status === 'logged' ? 'lc-chip lc-chip--outline-blue' : e.status === 'failed' ? 'lc-chip lc-chip--red' : e.status === 'review' ? 'lc-chip lc-chip--ink' : 'lc-chip';
  return (
    <span className={cls} title={e.error ?? undefined}>
      {STATUS_LABEL[e.status]}
    </span>
  );
}

const SOURCE_ICON = { upload: 'photo_camera', paypal: 'account_balance_wallet', manual: 'edit_note' } as const;

export default async function RecordsPage({ run, session, searchParams, path }: PageProps) {
  const can = (p: string) => session.permissions.has(p);
  const thisYear = new Date().getUTCFullYear();
  const year = Number(searchParams.year) || thisYear;
  const month = Number(searchParams.month) || undefined;
  const status = searchParams.status === 'review' || searchParams.status === 'logged' ? searchParams.status : undefined;
  const category = CATEGORIES.find((c) => c === searchParams.category);
  const source = SOURCES.find((s) => s === searchParams.source);
  const data = await run(async (ctx) => {
    const [rows, all, years, reading, ai, paypal] = await Promise.all([
      svc.listEntries(ctx, { year, month, status, category, source, q: searchParams.q }),
      svc.listEntries(ctx, { year }),
      svc.years(ctx),
      svc.readingStatus(ctx),
      llmConfigured(ctx),
      svc.paypalConnected(ctx),
    ]);
    return { rows, all, years, reading, ai, paypal };
  });

  const dated = data.all.filter((e) => e.date && (e.status === 'logged' || e.status === 'review'));
  // Totals per currency, never added across currencies.
  const totals = (kind: RecordEntry['kind']) => {
    const m = new Map<string, number>();
    for (const e of dated) if (e.kind === kind && e.amountCents != null) m.set(e.currency, (m.get(e.currency) ?? 0) + e.amountCents);
    return [...m].map(([c, v]) => fmt.moneyCents(v, c)).join(' + ') || fmt.moneyCents(0, 'USD');
  };
  const toCheck = data.all.filter((e) => e.status === 'review' || e.status === 'failed').length;
  const qs = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { year: searchParams.year, month: searchParams.month, q: searchParams.q, category, source, status, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `${path}?${s}` : path;
  };

  const columns: Column<RecordEntry>[] = [
    { key: 'date', header: 'Date', width: '110px', render: (e) => <span className="lc-mono" style={{ fontSize: 12 }}>{e.date ?? '—'}</span> },
    {
      key: 'payee',
      header: 'Paid to / from',
      width: 'minmax(240px,1.6fr)',
      render: (e) => (
        <span className="lc-cell-media">
          <Cover icon={SOURCE_ICON[e.source]} />
          <span className="lc-cell-stack">
            <span className="lc-cell-strong lc-ellipsis">{e.status === 'processing' ? 'Reading…' : e.payee ?? (e.status === 'failed' ? 'Could not read this file' : 'Unknown payee')}</span>
            <span className="lc-cell-sub lc-ellipsis" title={e.notes ?? undefined}>
              {e.description ?? e.notes ?? SOURCE_LABEL[e.source]}
              {e.description && e.notes && e.notes !== e.description ? ` · “${e.notes}”` : ''}
            </span>
          </span>
        </span>
      ),
    },
    { key: 'category', header: 'Category', width: 'minmax(160px,1fr)', render: (e) => <span className="lc-ellipsis" style={{ fontSize: 13, color: 'var(--lc-text-2)' }}>{e.category ? CATEGORY_LABEL[e.category] : '—'}</span> },
    { key: 'amount', header: 'Amount', width: '140px', align: 'right', render: (e) => <Amount e={e} /> },
    { key: 'status', header: 'Status', width: '130px', render: (e) => <StatusChip e={e} /> },
    { key: 'source', header: 'From', width: '90px', render: (e) => <span style={{ fontSize: 13, color: 'var(--lc-muted)' }}>{SOURCE_LABEL[e.source]}</span> },
  ];

  return (
    <Page>
      {data.reading.processing > 0 && <PollUntilDone endpoint="/records/status" done={['idle']} intervalMs={2500} />}
      <PageHeader
        title="Taxes & records"
        description={`Receipts, invoices and payment screenshots for the books. Claude reads each one, logs it, and files it in Drive under ${ROOT_FOLDER} › year › month › day.`}
        actions={
          <>
            <LinkButton href={`/api/v1/records/export?year=${year}`} icon="download" external>
              Export {year}
            </LinkButton>
            {can(svc.WRITE) && (
              <FormModal
                title="Add a record by hand"
                description="For cash and anything without a receipt."
                trigger={{ label: 'Add by hand', icon: 'edit_note' }}
                endpoint="/records/entries"
                fields={manualFields}
                initial={{ date: new Date().toISOString().slice(0, 10), kind: 'expense', category: 'other', currency: 'USD' }}
                success="Logged"
              />
            )}
          </>
        }
      />

      {!data.ai && (
        <Banner icon="smart_toy" warn>
          Receipts can be uploaded, but nothing reads them until an Anthropic key is set. {can('settings:credentials') ? <Link href="/settings/integrations">Add it under Settings → Integrations</Link> : 'Ask an admin to add one under Settings → Integrations'}, then press “Read again” on each one.
        </Banner>
      )}

      {can(svc.WRITE) && (
        <UploadZone endpoint="/records/upload" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,.pdf,.jpg,.jpeg,.png,.webp" label="Drop receipts, invoices or payment screenshots here, or click to choose (photos, screenshots or PDFs)" />
      )}

      {!data.paypal && (
        <InlineNote icon="account_balance_wallet">
          Pay editors or buy things with PayPal? <Link href="/records/paypal">Connect PayPal</Link> and those payments log themselves, each with a record in its date folder.
        </InlineNote>
      )}

      <div className="lc-toolbar">
        <FilterPills
          items={[
            { label: 'All', count: data.all.length, href: qs({ status: undefined }), active: !status },
            { label: 'Check these', count: toCheck, href: qs({ status: 'review' }), active: status === 'review' },
            { label: 'Logged', count: data.all.filter((e) => e.status === 'logged').length, href: qs({ status: 'logged' }), active: status === 'logged' },
          ]}
        />
        <FilterSelect param="year" allLabel={String(thisYear)} options={data.years.filter((y) => y !== thisYear).map((y) => ({ value: String(y), label: String(y) }))} minWidth={100} />
        <FilterSelect param="month" allLabel="All months" options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} minWidth={140} />
        <FilterSelect param="category" allLabel="All categories" options={CATEGORY_OPTIONS} minWidth={180} />
        <SearchInput placeholder="Search payee, note, number" />
        <span className="lc-toolbar-end">
          {year}: {totals('expense')} out · {totals('income')} in
        </span>
      </div>

      <DataTable
        rows={data.rows}
        rowKey={(e) => e.id}
        rowHref={(e) => `/records/${e.id}`}
        columns={columns}
        minWidth={900}
        empty={searchParams.q || status || month || category || source ? 'Nothing matches.' : `No records for ${year} yet. Drop a receipt or a payment screenshot above.`}
      />
      <p className="lc-muted" style={{ fontSize: 12, marginTop: 8 }}>
        Files live in Drive under <Link href="/drive">{ROOT_FOLDER}</Link>, marked confidential.
      </p>
    </Page>
  );
}
