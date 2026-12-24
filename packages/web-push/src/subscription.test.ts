import { expect, test } from 'bun:test';
import type { WebPushSubscription } from './index.ts';

/** The README's narrowing of the browser's `PushSubscriptionJSON`. */
function toWebPushSubscription({
  endpoint,
  keys,
}: PushSubscriptionJSON): WebPushSubscription | undefined {
  const p256dh = keys?.['p256dh'];
  const auth = keys?.['auth'];
  if (endpoint === undefined || p256dh === undefined || auth === undefined) return undefined;
  return { endpoint, keys: { p256dh, auth } };
}

test('the browser type needs narrowing before it is a WebPushSubscription', () => {
  const received: PushSubscriptionJSON = {
    endpoint: 'https://push.example.net/a',
    expirationTime: null,
    keys: { p256dh: 'public', auth: 'secret' },
  };
  // @ts-expect-error `toJSON()` types `endpoint` and `keys` as optional.
  const unchecked: WebPushSubscription = received;

  expect(toWebPushSubscription(unchecked)).toEqual({
    endpoint: 'https://push.example.net/a',
    keys: { p256dh: 'public', auth: 'secret' },
  });
  expect(toWebPushSubscription({ keys: { p256dh: 'public', auth: 'secret' } })).toBeUndefined();
  expect(toWebPushSubscription({ endpoint: 'https://push.example.net/a' })).toBeUndefined();
});
