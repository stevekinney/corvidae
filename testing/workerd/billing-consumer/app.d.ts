import type { Billing } from '@lostgradient/billing';
import type { Account } from './accounts.ts';

declare global {
  // What the `handle` hook in `worker.ts` puts on every request.
  interface VelveteenLocals {
    account: Account | null;
    accounts: readonly Account[];
    billing: Billing<'export'>;
  }
}
