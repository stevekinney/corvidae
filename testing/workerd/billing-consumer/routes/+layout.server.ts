import type { ServerLoadEvent } from '@lostgradient/velveteen/server';

export function load({ locals, url }: ServerLoadEvent) {
  return {
    account: locals.account,
    path: url.pathname,
    // What billing added on the way back from Stripe. Anyone can type it, so it decides nothing.
    outcome: url.searchParams.get('billing'),
  };
}
