import { defineWeb } from '@labelconsole/core/web';
import { manifest } from './manifest';
import RecordPage from './ui/entry';
import PayPalPage from './ui/paypal';
import RecordsPage from './ui/records';
import SummaryPage from './ui/summary';

export default defineWeb({
  manifest,
  pages: [
    { path: 'records', permission: 'records:read', component: RecordsPage },
    { path: 'records/summary', permission: 'records:read', component: SummaryPage },
    { path: 'records/paypal', permission: 'records:read', component: PayPalPage },
    { path: 'records/:id', permission: 'records:read', component: RecordPage },
  ],
});
