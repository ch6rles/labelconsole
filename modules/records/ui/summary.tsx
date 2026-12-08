import Link from 'next/link';
import type { PageProps } from '@labelconsole/core/web';
import { BarChart, Card, EmptyState, InlineNote, KV, LinkButton, Page, PageHeader, StatCard, fmt } from '@labelconsole/ui';
import { FilterSelect } from '@labelconsole/ui/client';
import { CATEGORY_LABEL, KIND_LABEL, MONTHS } from '../categories';
import * as svc from '../service';

/** Taxes & records → Tax summary: the year's totals by category, ready for an accountant. */
export default async function SummaryPage({ run, searchParams }: PageProps) {
  const thisYear = new Date().getUTCFullYear();
  const year = Number(searchParams.year) || thisYear;
  const [s, years] = await run((ctx) => Promise.all([svc.yearSummary(ctx, year), svc.years(ctx)]));
  const toCheck = s.counts.review + s.counts.failed;

  return (
    <Page>
      <PageHeader
        title={`Tax summary ${year}`}
        description="Money in and out by category, from every logged and to-check record dated this year. Amounts in different currencies are kept apart."
        actions={
          <>
            <FilterSelect param="year" allLabel={String(thisYear)} options={years.filter((y) => y !== thisYear).map((y) => ({ value: String(y), label: String(y) }))} minWidth={100} />
            <LinkButton href={`/api/v1/records/export?year=${year}`} icon="download" variant="primary" external>
              Export CSV
            </LinkButton>
          </>
        }
      />
      {toCheck > 0 && (
        <InlineNote icon="fact_check">
          {toCheck} record{toCheck === 1 ? '' : 's'} still need a check before the totals are final. <Link href={`/records?status=review&year=${year}`}>Review them</Link>.
        </InlineNote>
      )}
      {s.currencies.length === 0 ? (
        <EmptyState icon="receipt_long" title={`Nothing logged for ${year}`}>
          Upload receipts or connect PayPal under Taxes & records, and the totals build up here.
        </EmptyState>
      ) : (
        s.currencies.map((c) => (
          <div key={c.currency} className="lc-stack">
            <div className="lc-grid-stats">
              <StatCard label={`Money out (${c.currency})`} icon="arrow_upward" value={fmt.moneyCents(c.outCents, c.currency)} />
              <StatCard label={`Money in (${c.currency})`} icon="arrow_downward" value={fmt.moneyCents(c.inCents, c.currency)} />
              <StatCard label="Refunds back" icon="undo" value={fmt.moneyCents(c.refundCents, c.currency)} />
              <StatCard label="Net" icon="balance" value={fmt.moneyCents(c.inCents + c.refundCents - c.outCents, c.currency)} />
              <StatCard label="Sales tax paid" icon="percent" value={fmt.moneyCents(c.taxCents, c.currency)} note="Included in money out" />
              <StatCard label="Payment fees" icon="credit_card" value={fmt.moneyCents(c.feeCents, c.currency)} note="PayPal fees, on top" />
            </div>
            <div className="lc-grid-2">
              <Card title="By category" sub={c.currency}>
                <div className="lc-stack">
                  {c.byCategory.map((r, i) => (
                    <KV
                      key={`${r.kind}-${r.category}`}
                      divided={i > 0}
                      k={
                        <Link href={`/records?year=${year}${r.category ? `&category=${r.category}` : ''}`} style={{ color: 'inherit' }}>
                          {r.category ? CATEGORY_LABEL[r.category] : 'Not categorised'}
                          <span className="lc-muted"> · {KIND_LABEL[r.kind].toLowerCase()} · {r.count}</span>
                        </Link>
                      }
                      v={fmt.moneyCents(r.cents, c.currency)}
                      tone={r.kind === 'expense' ? undefined : 'accent'}
                    />
                  ))}
                </div>
              </Card>
              <Card title="Money out by month" sub={c.currency}>
                <BarChart data={c.byMonth.map((m) => ({ label: MONTHS[m.month - 1].slice(0, 3), value: m.outCents / 100 }))} format={(v) => fmt.money(v, c.currency, { decimals: 0 })} />
              </Card>
            </div>
          </div>
        ))
      )}
      <p className="lc-muted" style={{ fontSize: 12 }}>
        Categories are close to the expense lines on a US Schedule C; the CSV has every record with its category, so an accountant can map them to any form. This is bookkeeping, not tax advice.
      </p>
    </Page>
  );
}
