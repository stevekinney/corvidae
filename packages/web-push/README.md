# Web Push

`@lostgradient/web-push` sends an encrypted [Web Push](https://www.rfc-editor.org/rfc/rfc8030) message to a browser subscription from a Worker, Node or Bun, and says whether to keep, retry or drop the subscription. It uses Web Crypto alone, keeps no state and schedules nothing.

## Workspace usage

Add `"@lostgradient/web-push": "workspace:*"` to the dependencies of the workspace that sends.

## Keys

Generate the application server's key pair once, and keep the private key with your other secrets:

```sh
npx @lostgradient/web-push
```

That runs the package's `generate-vapid-keys` command. It prints one JSON object with `publicKey` (65 bytes) and `privateKey` (32 bytes), both unpadded base64url, and writes no file. The browser takes `publicKey` as `applicationServerKey` when it subscribes.

## Sending

```typescript
import { sendWebPush, type WebPushSubscription } from '@lostgradient/web-push';

declare const subscription: WebPushSubscription;
declare const keys: { publicKey: string; privateKey: string };
declare function forget(endpoint: string): Promise<void>;

const result = await sendWebPush(subscription, JSON.stringify({ title: 'Water the plants' }), {
  vapid: { ...keys, subject: 'mailto:push@example.com' },
  urgency: 'high',
  signal: AbortSignal.timeout(10_000),
});
if (result.outcome === 'gone') await forget(subscription.endpoint);
```

`WebPushSubscription` holds the parts of a browser subscription a message needs. The browser's `subscription.toJSON()` returns them, but its type, `PushSubscriptionJSON`, marks `endpoint` and `keys` optional, so assigning one to a `WebPushSubscription` does not type-check. Narrow what your server received first:

```typescript
import type { WebPushSubscription } from '@lostgradient/web-push';

export function toWebPushSubscription({
  endpoint,
  keys,
}: PushSubscriptionJSON): WebPushSubscription | undefined {
  const p256dh = keys?.['p256dh'];
  const auth = keys?.['auth'];
  if (endpoint === undefined || p256dh === undefined || auth === undefined) return undefined;
  return { endpoint, keys: { p256dh, auth } };
}
```

That checks only that the parts are present. `sendWebPush` checks what they hold.

## Timeouts

There is no default timeout. A push endpoint is an address a user registers, and one that accepts the connection and never answers leaves the send pending. A caller sending to many endpoints needs to pass a `signal`, such as `AbortSignal.timeout(10_000)` for each send. An aborted send returns `retry-later` with no `statusCode`, like any failed request: the message may or may not have arrived.

| `outcome` | When | What to do |
| --- | --- | --- |
| `delivered` | Any 2xx: the push service accepted the message. It does not mean the browser has shown it. | Nothing. |
| `gone` | 404 or 410. | Delete the subscription. |
| `retry-later` | 429, 5xx or a request that failed or was aborted, with `retryAfterSeconds` when the service gave one. | Keep it and try later. |
| `rejected` | Any other status, a redirect included, which is never followed. | Fix the request; sending it again will not help. |

`retryAfterSeconds` comes from a `Retry-After` in seconds or as an HTTP date, is never negative and is at most 86400. A header in neither form gives no delay.

Options: `timeToLiveSeconds` (how long the service keeps an undelivered message, one day by default), `urgency` (`very-low`, `low`, `normal` or `high`), `topic` (1 to 32 base64url characters; a newer message replaces an undelivered one with the same topic), `signal` (ends the request; see above) and `fetch`, which replaces the platform `fetch` in tests.

## What is refused

`sendWebPush` throws a `WebPushError` before making any request when an argument is wrong, with a `code` to branch on. Its message never carries the endpoint, a key or the payload, and a failed request returns a result that carries no error at all, because the endpoint is a secret address.

- A payload over 3,993 bytes (`MAXIMUM_PAYLOAD_BYTES`), counted in UTF-8 bytes for a string.
- An endpoint that is not HTTPS, carries credentials, or does not name a public host: a single label such as `intranet`, `localhost`, `*.localhost`, `.local`, `.localdomain`, `.internal`, `home.arpa` and every name under it, a private, loopback, link-local or other special-purpose IPv4 literal, and any IPv6 literal outside global unicast or inside a block that carries an IPv4 address.
- A subscription or VAPID key of the wrong size or shape, a subscription key off the P-256 curve, or a `subject` that is not a `mailto:` or `https:` URI.

The host is judged by its text after URL parsing. There is no DNS lookup, so a public name that resolves to a private address is not refused, and no option relaxes the check.

Messages are not padded: the push service can tell how long each payload is.

## Internationalized push hosts

[RFC 8292 section 2](https://www.rfc-editor.org/rfc/rfc8292#section-2) makes the VAPID token's `aud` claim the Unicode serialization of the endpoint's origin. This package sends the ASCII (punycode) form that `URL.origin` gives. The two differ only for an internationalized host name, and a push service at one that compares the Unicode form would reject the request.
