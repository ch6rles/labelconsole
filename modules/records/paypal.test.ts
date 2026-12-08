import { describe, expect, it } from 'vitest';
import { folderPathFor } from './categories';
import { classify, localDate, parseTransaction, windows } from './paypal';
import { fileNameFor, syncRange } from './service';

const RAW = {
  transaction_info: {
    transaction_id: '5TY05013RG002845M',
    transaction_event_code: 'T0006',
    transaction_initiation_date: '2026-03-01T03:15:00+0000',
    transaction_amount: { currency_code: 'usd', value: '-54.99' },
    fee_amount: { currency_code: 'USD', value: '0.00' },
    transaction_status: 'S',
    transaction_subject: 'Adobe Creative Cloud',
  },
  payer_info: { email_address: 'Billing@Adobe.test', payer_name: { alternate_full_name: 'Adobe Inc.' } },
  cart_info: { item_details: [{ item_name: 'Creative Cloud All Apps' }] },
};

describe('PayPal transactions', () => {
  it('normalises a Transaction Search entry', () => {
    expect(parseTransaction(RAW)).toEqual({
      id: '5TY05013RG002845M',
      occurredAt: '2026-03-01T03:15:00.000Z',
      date: '2026-03-01',
      eventCode: 'T0006',
      status: 'S',
      amountCents: -5499,
      currency: 'USD',
      feeCents: null,
      counterpartyName: 'Adobe Inc.',
      counterpartyEmail: 'billing@adobe.test',
      subject: 'Adobe Creative Cloud',
      note: null,
      invoiceId: null,
      items: ['Creative Cloud All Apps'],
    });
    expect(parseTransaction({ transaction_info: { transaction_id: 'x' } })).toBeNull();
    expect(parseTransaction(null)).toBeNull();
  });

  it('keeps payments and refunds, and leaves out transfers, fees and failures', () => {
    const t = parseTransaction(RAW)!;
    expect(classify(t)).toBe('expense');
    expect(classify({ ...t, amountCents: 1000 })).toBe('income');
    expect(classify({ ...t, eventCode: 'T1107', amountCents: 5499 })).toBe('refund');
    expect(classify({ ...t, eventCode: 'T0400' })).toBeNull(); // to the bank
    expect(classify({ ...t, eventCode: 'T0200' })).toBeNull(); // currency conversion
    expect(classify({ ...t, eventCode: 'T0100' })).toBeNull(); // fee on its own
    expect(classify({ ...t, status: 'D' })).toBeNull();
    expect(classify({ ...t, status: 'V' })).toBeNull();
  });

  it('dates a payment in the label’s time zone', () => {
    // 03:15 UTC on March 1 is still February 28 in Los Angeles.
    expect(localDate('2026-03-01T03:15:00Z', 'America/Los_Angeles')).toBe('2026-02-28');
    expect(localDate('2026-03-01T03:15:00Z', 'Not/AZone')).toBe('2026-03-01');
  });

  it('splits a range into 31-day windows', () => {
    const w = windows(new Date('2026-01-01T00:00:00Z'), new Date('2026-03-15T00:00:00Z'));
    expect(w).toHaveLength(3);
    for (const [a, b] of w) expect(b.getTime() - a.getTime()).toBeLessThan(31 * 86400_000);
    expect(w.at(-1)![1].toISOString()).toBe('2026-03-15T00:00:00.000Z');
  });

  it('re-reads ten days on each sync, from January 1 or the chosen start', () => {
    const now = new Date('2026-06-20T12:00:00Z');
    expect(syncRange(null, now).start.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(syncRange({ syncedThrough: null, startFrom: '2025-07-01' }, now).start.toISOString()).toBe('2025-07-01T00:00:00.000Z');
    expect(syncRange({ syncedThrough: new Date('2026-06-19T12:00:00Z'), startFrom: null }, now).start.toISOString()).toBe('2026-06-09T12:00:00.000Z');
  });
});

describe('Drive folders and names for records', () => {
  it('nests by year, month and day', () => {
    expect(folderPathFor('2026-12-08')).toBe('Tax Records/2026/12 December/08');
    expect(folderPathFor('2027-01-31')).toBe('Tax Records/2027/01 January/31');
  });

  it('names files so they sort by date and read at a glance', () => {
    expect(fileNameFor({ date: '2026-12-08', payee: 'Adobe / Inc: "CC"', description: null, amountCents: 5499, currency: 'USD', source: 'upload' }, 'jpg')).toBe('2026-12-08 Adobe Inc CC 54.99 USD.jpg');
    expect(fileNameFor({ date: null, payee: null, description: null, amountCents: null, currency: 'USD', source: 'upload' }, 'pdf')).toBe('Undated Receipt.pdf');
  });
});
