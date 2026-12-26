import { error, redirect, type RequestEvent } from '@lostgradient/velveteen/server';

// Stands in for signing in: it remembers which of the two accounts was picked.
export async function POST({ request, cookies, locals, url }: RequestEvent) {
  const picked = (await request.formData()).get('account');
  const account = locals.accounts?.find(({ id }) => id === picked);
  if (!account) error(400, 'There is no such account.');
  // Some browsers drop a secure cookie from http://localhost, where you run this.
  const secure = url.protocol === 'https:';
  cookies.set('account', account.id, { path: '/', httpOnly: true, secure, sameSite: 'lax' });
  redirect(303, '/plan');
}
