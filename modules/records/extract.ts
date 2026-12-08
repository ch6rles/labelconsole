import { z } from 'zod';
import { CATEGORIES } from './categories';

/** What Claude returns for a receipt, invoice or payment screenshot. Every field nullable: only what the image says. */
export const ReceiptSchema = z.object({
  isFinancialRecord: z.boolean().describe('false when the image is not a receipt, invoice, payment confirmation or bank/app transaction screenshot'),
  documentType: z.string().nullable().describe('e.g. receipt, invoice, PayPal payment screenshot, Cash App screenshot, bank transfer confirmation, order confirmation email'),
  kind: z.enum(['expense', 'income', 'refund']).describe('expense: the label paid; income: the label was paid; refund: money came back for an earlier purchase'),
  date: z.string().nullable().describe('ISO YYYY-MM-DD of the transaction (purchase or payment date), not a due date or print date'),
  payee: z.string().nullable().describe('who was paid (the shop, company or person); for income, who paid'),
  description: z.string().nullable().describe('what it was for, in a few words, e.g. "Lyric video edit for Slow Dissolve" or "Adobe Creative Cloud monthly"'),
  total: z.number().nullable().describe('the final amount paid, including tax and tip, as a positive number'),
  currency: z.string().nullable().describe('ISO 4217 code, e.g. USD, EUR, GBP'),
  tax: z.number().nullable().describe('sales tax / VAT / GST included in the total, if shown'),
  category: z.enum(CATEGORIES).describe('the best bookkeeping category for a small record label'),
  paymentMethod: z.string().nullable().describe('e.g. PayPal, Visa ending 4242, Cash App, Zelle, cash'),
  reference: z.string().nullable().describe('receipt, order, invoice or transaction number'),
  lineItems: z.array(z.object({ description: z.string(), amount: z.number().nullable() })).describe('items listed, at most 20'),
  confidence: z.enum(['high', 'medium', 'low']).describe('high only when date, total and payee are clearly legible'),
  issues: z.string().nullable().describe('anything a person should check: blurry total, two dates, partial screenshot, foreign currency…'),
});
export type ReceiptRead = z.infer<typeof ReceiptSchema>;

export const RECEIPT_SYSTEM = `You do bookkeeping for a small independent record label. You read photos of receipts, invoices, order confirmations and screenshots of payments (PayPal, Cash App, Venmo, Zelle, bank apps, Stripe, email receipts) and log them for tax records.

Report only what the image shows. If a field is missing or unreadable, return null rather than guessing; never invent a date or amount. Use the transaction date, converting it to ISO YYYY-MM-DD (US-style dates like 03/04/2026 are month/day unless the document is clearly from a country that writes day/month). The total is what was actually paid, including tax, tips and fees, as a positive number.

Choose the category a label's bookkeeper would: payments to video editors and content creators who edit clips are "editing"; other freelancers (designers, photographers, session players) are "contractors"; Meta/TikTok/Google/Spotify Marquee ads are "advertising"; playlist pitching, PR and promo services are "promotion"; DistroKid/TuneCore/CD Baby and similar are "distribution"; mixing, mastering and studio time are "studio". Money the label received is "sales", "royalties_received" or "other_income".

A person checks anything you mark medium or low confidence, so be honest about what you could not read.`;

/** PayPal transactions the rules could not place, categorised in one call. */
export const CategoriseSchema = z.object({
  items: z.array(z.object({ id: z.string(), category: z.enum(CATEGORIES), description: z.string().nullable().describe('what it was for, in a few words; null if unclear') })),
});

export const CATEGORISE_SYSTEM = `You do bookkeeping for a small independent record label. For each PayPal transaction, pick the bookkeeping category and, when the payee, note or item names make it clear, a short description of what it was for. Payments to people who edit videos or clips are "editing"; other freelancers are "contractors". Use "other" when nothing points to a category. Return every id you were given.`;
