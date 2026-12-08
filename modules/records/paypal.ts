import { ProviderError } from '@labelconsole/core/errors';
import { fetchJson } from '@labelconsole/core/http';
import type { EntryKind } from './categories';

/**
 * PayPal, read through the label's own REST app (client ID and secret from
 * developer.paypal.com) with the Transaction Search API. PayPal only lets an
 * app read its own account this way, which is exactly what the label wants;
 * nothing is ever sent or changed in PayPal.
 *
 * Limits worth knowing: one request covers at most 31 days, a page holds at
 * most 500 transactions, and new transactions can take up to three hours to
 * appear, so each sync re-reads the last few days.
 */
export type PayPalEnv = 'live' | 'sandbox';
export const PAYPAL_BASE: Record<PayPalEnv, string> = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
export const WINDOW_DAYS = 31;

export type PayPalTx = {
  id: string;
  /** When it happened (ISO timestamp). */
  occurredAt: string;
  /** Calendar date of the transaction in UTC; the sync converts it to the label's time zone. */
  date: string;
  eventCode: string;
  /** S success, P pending, V reversed, D denied. */
  status: string;
  /** Signed: negative when money left the account. */
  amountCents: number;
  currency: string;
  /** Positive fee PayPal kept, if any. */
  feeCents: number | null;
  counterpartyName: string | null;
  counterpartyEmail: string | null;
  subject: string | null;
  note: string | null;
  invoiceId: string | null;
  items: string[];
};

export interface PayPalClient {
  /** Every transaction between start and end (end exclusive), all pages. */
  transactions(start: Date, end: Date): Promise<PayPalTx[]>;
}

const cents = (v: unknown) => {
  const n = Number((v as { value?: string } | undefined)?.value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Normalise one `transaction_details` entry. Returns null for anything without an id or amount. */
export function parseTransaction(raw: unknown): PayPalTx | null {
  const r = (raw ?? {}) as Record<string, any>;
  const info = (r.transaction_info ?? {}) as Record<string, any>;
  const payer = (r.payer_info ?? {}) as Record<string, any>;
  const id = str(info.transaction_id);
  const amount = cents(info.transaction_amount);
  const when = str(info.transaction_initiation_date) ?? str(info.transaction_updated_date);
  if (!id || amount === null || !when) return null;
  const parsed = new Date(when.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (Number.isNaN(parsed.getTime())) return null;
  const name = payer.payer_name ?? {};
  const fullName = str(name.alternate_full_name) ?? ([str(name.given_name), str(name.surname)].filter(Boolean).join(' ') || null);
  const fee = cents(info.fee_amount);
  const items = Array.isArray(r.cart_info?.item_details) ? (r.cart_info.item_details as Array<Record<string, unknown>>).map((i) => str(i.item_name) ?? str(i.item_description)).filter((x): x is string => Boolean(x)) : [];
  return {
    id,
    occurredAt: parsed.toISOString(),
    date: parsed.toISOString().slice(0, 10),
    eventCode: str(info.transaction_event_code) ?? '',
    status: str(info.transaction_status) ?? 'S',
    amountCents: amount,
    currency: (str(info.transaction_amount?.currency_code) ?? 'USD').toUpperCase(),
    feeCents: fee === null || fee === 0 ? null : Math.abs(fee),
    counterpartyName: fullName ?? str(r.shipping_info?.name) ?? str(payer.payer_name?.business_name),
    counterpartyEmail: str(payer.email_address)?.toLowerCase() ?? null,
    subject: str(info.transaction_subject),
    note: str(info.transaction_note),
    invoiceId: str(info.invoice_id),
    items: items.slice(0, 20),
  };
}

/**
 * Which way a transaction goes in the books, or null to leave it out.
 * Kept: payments (T00xx) and refunds/reversals (T11xx) that succeeded or are
 * pending. Left out: fees on their own (they ride on the payment), currency
 * conversions, moves to and from the bank, holds and adjustments, which are
 * not income or spending.
 */
export function classify(tx: PayPalTx): EntryKind | null {
  if (tx.status !== 'S' && tx.status !== 'P') return null;
  if (tx.amountCents === 0) return null;
  const group = tx.eventCode.slice(0, 3);
  if (group === 'T00') return tx.amountCents < 0 ? 'expense' : 'income';
  if (group === 'T11') return tx.amountCents > 0 ? 'refund' : 'expense';
  return null;
}

/** The calendar date of an instant in a time zone (falls back to UTC for an unknown zone). */
export function localDate(at: string | Date, timeZone = 'UTC') {
  const d = typeof at === 'string' ? new Date(at) : at;
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** Windows of at most 31 days covering [start, end). */
export function windows(start: Date, end: Date): Array<[Date, Date]> {
  const out: Array<[Date, Date]> = [];
  let from = start;
  while (from < end) {
    const to = new Date(Math.min(end.getTime(), from.getTime() + WINDOW_DAYS * 86400_000 - 1000));
    out.push([from, to]);
    from = new Date(to.getTime() + 1000);
  }
  return out;
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export class PayPalRestClient implements PayPalClient {
  private token: string | null = null;
  private readonly base: string;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    env: PayPalEnv = 'live',
  ) {
    this.base = PAYPAL_BASE[env];
  }

  private async auth() {
    if (this.token) return this.token;
    try {
      const res = await fetchJson<{ access_token?: string }>(`${this.base}/v1/oauth2/token`, {
        provider: 'paypal',
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials',
      });
      if (!res?.access_token) throw new ProviderError('paypal', 'PayPal did not return an access token', { transient: false });
      this.token = res.access_token;
      return this.token;
    } catch (err) {
      if (err instanceof ProviderError && (err.upstreamStatus === 401 || err.upstreamStatus === 400)) {
        throw new ProviderError('paypal', 'PayPal rejected the client ID and secret. Check they are the Live (not Sandbox) credentials of your app, under Settings → Integrations.', { status: err.upstreamStatus, transient: false });
      }
      throw err;
    }
  }

  async transactions(start: Date, end: Date): Promise<PayPalTx[]> {
    const token = await this.auth();
    const out: PayPalTx[] = [];
    for (const [from, to] of windows(start, end)) {
      for (let page = 1; page <= 50; page++) {
        const q = new URLSearchParams({ start_date: iso(from), end_date: iso(to), fields: 'transaction_info,payer_info,shipping_info,cart_info', page_size: '500', page: String(page) });
        let res: { transaction_details?: unknown[]; total_pages?: number } | null;
        try {
          res = await fetchJson(`${this.base}/v1/reporting/transactions?${q}`, { provider: 'paypal', headers: { authorization: `Bearer ${token}` }, timeoutMs: 30_000 });
        } catch (err) {
          if (err instanceof ProviderError && err.upstreamStatus === 403) {
            throw new ProviderError('paypal', 'This PayPal app is not allowed to read transactions. In the PayPal developer dashboard, open the app, turn on "Transaction search" under Features, save, and try again (PayPal can take a few hours to apply it).', { status: 403, transient: false });
          }
          throw err;
        }
        for (const raw of res?.transaction_details ?? []) {
          const tx = parseTransaction(raw);
          if (tx) out.push(tx);
        }
        if (!res?.total_pages || page >= res.total_pages) break;
      }
    }
    return out;
  }
}

type Factory = (secret: Record<string, string>) => PayPalClient;
let override: Factory | null = null;

/** Tests swap the client for a fake. */
export function setPayPalClientFactory(f: Factory | null) {
  override = f;
}

export function paypalClient(secret: Record<string, string>): PayPalClient {
  if (override) return override(secret);
  if (!secret.clientId || !secret.clientSecret) throw new ProviderError('paypal', 'The PayPal integration needs a client ID and secret', { transient: false });
  const env: PayPalEnv = secret.environment?.toLowerCase() === 'sandbox' ? 'sandbox' : 'live';
  return new PayPalRestClient(secret.clientId, secret.clientSecret, env);
}
