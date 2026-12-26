import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // `null` is a visitor who has not picked an account.
  if (!account) return { open: null, summary: null };
  // Decide access on the server, and send a locked account nothing it has not paid for. The
  // summary says why it is locked.
  return {
    open: await billing.has(account.id, 'export'),
    summary: await billing.summary(account.id),
  };
}
