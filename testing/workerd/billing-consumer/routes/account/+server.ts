import { redirect, type RequestEvent } from '@lostgradient/velveteen/server';

// Stands in for signing in: it remembers which of the two accounts was picked.
export async function POST({ request, cookies, url }: RequestEvent) {
  const form = await request.formData();
  const account = form.get('account');
  if (typeof account === 'string') {
    // Some browsers drop a secure cookie from http://localhost, where you run this.
    const secure = url.protocol === 'https:';
    cookies.set('account', account, { path: '/', httpOnly: true, secure, sameSite: 'lax' });
  }
  redirect(303, '/plan');
}
