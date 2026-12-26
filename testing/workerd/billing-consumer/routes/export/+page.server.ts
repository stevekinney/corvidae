import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // Decide access on the server, and send a locked account nothing it has not paid for.
  // `null` is a visitor who has not picked an account.
  return { open: account ? await billing.has(account.id, 'export') : null };
}
