import Link from 'next/link';
import type { PageProps } from '@labelconsole/core/web';
import { Banner, Card, InlineNote, KV, LinkButton, Page, PageHeader, fmt } from '@labelconsole/ui';
import { ActionButton, AutoSaveFields, PollUntilDone } from '@labelconsole/ui/client';
import { CATEGORY_LABEL, KIND_LABEL, SOURCE_LABEL, folderPathFor, INBOX_FOLDER } from '../categories';
import * as svc from '../service';
import { entryFields } from './fields';
import { Amount, StatusChip } from './records';

export default async function RecordPage({ run, params, session }: PageProps) {
  const can = (p: string) => session.permissions.has(p);
  const { entry: e, file, contact } = await run((ctx) => svc.getEntry(ctx, params.id));
  const canWrite = can(svc.WRITE);
  const fileUrl = file ? `/api/v1/drive/files/${file.id}/content` : null;
  const isImage = file && /^image\//.test(file.mime);
  const read = e.readOut;

  return (
    <Page>
      {e.status === 'processing' && <PollUntilDone endpoint="/records/status" done={['idle']} intervalMs={2000} />}
      <PageHeader
        title={e.status === 'processing' ? 'Reading receipt…' : e.payee ?? 'Untitled record'}
        description={[e.date ? fmt.date(e.date) : 'No date yet', KIND_LABEL[e.kind], e.category ? CATEGORY_LABEL[e.category] : null, `from ${SOURCE_LABEL[e.source].toLowerCase()}`].filter(Boolean).join(' · ')}
        actions={
          <>
            {file && can('drive:read') && (
              <LinkButton href={`/drive/files/${file.id}`} icon="folder_open">
                Open in Drive
              </LinkButton>
            )}
            {canWrite && e.source === 'upload' && (e.status === 'failed' || e.status === 'review') && <ActionButton endpoint={`/records/entries/${e.id}/reread`} label="Read again" icon="refresh" success="Reading it again" />}
            {can(svc.DELETE) && (
              <ActionButton
                endpoint={`/records/entries/${e.id}`}
                method="DELETE"
                label="Delete"
                icon="delete"
                variant="danger"
                confirm={file ? 'Delete this record and its file in Drive?' : 'Delete this record?'}
                redirectTo="/records"
                success="Deleted"
              />
            )}
            {canWrite && e.status === 'review' && <ActionButton endpoint={`/records/entries/${e.id}/confirm`} label="Looks right" icon="check" variant="primary" success="Logged" />}
          </>
        }
      />

      {e.status === 'processing' && <InlineNote icon="hourglass_top">Claude is reading this now. It usually takes a few seconds; the page updates by itself.</InlineNote>}
      {e.status === 'failed' && (
        <Banner icon="error" warn>
          This couldn’t be read: {e.error ?? 'unknown error'}. Fill in the details by hand, or press “Read again”.
        </Banner>
      )}
      {e.status === 'review' && (
        <Banner icon="fact_check">
          {read?.issues ? `Check this: ${read.issues}` : e.source === 'paypal' ? 'Pick a category for this PayPal payment, then press “Looks right”.' : 'Claude wasn’t fully sure. Check the details, correct anything wrong, then press “Looks right”.'}
        </Banner>
      )}

      <div className="lc-grid-2">
        <Card title={e.source === 'paypal' ? 'PayPal payment' : 'Receipt'} sub={file ? <span className="lc-ellipsis">{file.name}</span> : undefined} padded={!isImage}>
          {isImage && fileUrl ? (
            <a href={fileUrl} target="_blank" rel="noreferrer" style={{ display: 'block', background: 'var(--lc-surface-2)' }}>
              <img src={fileUrl} alt={`Receipt: ${e.payee ?? file!.name}`} style={{ display: 'block', width: '100%', maxHeight: 720, objectFit: 'contain' }} />
            </a>
          ) : file && file.mime === 'application/pdf' ? (
            <LinkButton href={`${fileUrl}`} icon="picture_as_pdf" external>
              Open the PDF
            </LinkButton>
          ) : (
            <div className="lc-stack">
              <KV k="Amount" v={<Amount e={e} />} />
              {e.feeCents != null && <KV k="PayPal fee" v={fmt.moneyCents(e.feeCents, e.currency)} />}
              {e.counterpartyEmail && <KV k="Email" v={e.counterpartyEmail} />}
              {e.source === 'paypal' && <KV k="Note" v={e.notes ? <span style={{ whiteSpace: 'pre-wrap' }}>{e.notes}</span> : <span className="lc-muted">No note with this payment</span>} />}
              {contact && <KV k="In Network" v={<Link href={`/network/contacts/${contact.id}`}>{contact.name}</Link>} />}
              {e.externalId && <KV k="Transaction" v={<span className="lc-mono">{e.externalId}</span>} />}
              {!file && e.source !== 'paypal' && <span className="lc-muted">No file: this record was typed in.</span>}
            </div>
          )}
        </Card>

        <Card title="Details" sub="Changes save as you type." actions={<StatusChip e={e} />}>
          {canWrite && e.status !== 'processing' ? (
            <AutoSaveFields endpoint={`/records/entries/${e.id}`} fields={entryFields} initial={e as unknown as Record<string, unknown>} />
          ) : (
            <div className="lc-stack">
              <KV k="Date" v={e.date ?? '—'} />
              <KV k="Amount" v={<Amount e={e} />} />
              <KV k="Category" v={e.category ? CATEGORY_LABEL[e.category] : '—'} />
              <KV k="What it was for" v={e.description ?? '—'} />
            </div>
          )}
          <p className="lc-muted" style={{ fontSize: 12, marginTop: 12 }}>
            Filed in Drive at {e.date ? folderPathFor(e.date) : INBOX_FOLDER}.{e.confirmedAt ? ` Checked ${fmt.date(e.confirmedAt)}.` : ''}
          </p>
        </Card>
      </div>

      {read && read.lineItems.length > 0 && (
        <Card title="What Claude read" sub={`${read.documentType ?? 'Document'} · ${read.confidence} confidence`}>
          <div className="lc-stack">
            {read.lineItems.map((li, i) => (
              <KV key={i} k={li.description} v={li.amount == null ? '—' : fmt.money(li.amount, e.currency)} divided={i > 0} />
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}
