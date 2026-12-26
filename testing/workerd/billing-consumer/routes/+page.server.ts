import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // What the account has, so that no card offers it again.
  return { summary: account ? await billing.summary(account.id) : null };
}
