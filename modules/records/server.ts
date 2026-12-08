import './types';
import { defineModule } from '@labelconsole/core/modules';
import { routes } from './api';
import { jobs } from './jobs';
import { manifest } from './manifest';
import { READ, reviewCount } from './service';

export default defineModule({
  manifest,
  routes,
  jobs,
  // PayPal can take up to three hours to show a transaction, so every three hours is plenty.
  schedules: [{ id: 'records-paypal', job: 'records.paypal-fanout', cron: '23 */3 * * *' }],
  attention: async (ctx) => {
    if (!ctx.can(READ)) return [];
    const n = await reviewCount(ctx);
    return [{ n, tone: 'ink', title: 'Tax records to check', sub: 'Receipts or payments Claude wasn’t sure about', href: '/records?status=review' }];
  },
});
