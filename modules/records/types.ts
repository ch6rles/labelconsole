export {};

declare module '@labelconsole/core/queue' {
  interface JobMap {
    /** Claude reads an uploaded receipt or payment screenshot and files it by date. */
    'records.read': { entryId: string };
    /** Every few hours: queue a PayPal sync for each label that connected PayPal. */
    'records.paypal-fanout': Record<string, never>;
    /** Read new PayPal transactions into the label's records. */
    'records.paypal-sync': { requestedBy?: string };
  }
}
