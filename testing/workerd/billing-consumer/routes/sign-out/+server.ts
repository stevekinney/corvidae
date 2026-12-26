import { redirect, type RequestEvent } from '@lostgradient/velveteen/server';

export function POST({ cookies, url }: RequestEvent) {
  const secure = url.protocol === 'https:';
  cookies.delete('account', { path: '/', httpOnly: true, secure, sameSite: 'lax' });
  redirect(303, '/');
}
