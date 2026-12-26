import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!account || !billing) error(500, 'The handle hook did not run.');
  // Decide access on the server, and send a locked account nothing it has not paid for.
  return { open: await billing.has(account.id, 'export') };
}
