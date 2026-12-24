import { beforeAll, describe, expect, test } from 'bun:test';
import type { SendWebPushOptions, WebPushSubscription } from './index.ts';
import { MAXIMUM_PAYLOAD_BYTES, sendWebPush, WebPushError } from './index.ts';
import { createPushService, createSubscriber, createVapid } from './subscriber.test-support.ts';

let vapid: SendWebPushOptions['vapid'];
beforeAll(async () => {
  vapid = await createVapid();
});

const created = () => new Response(null, { status: 201 });

/** The error a refused call throws, after checking nothing was sent. */
async function refusal(
  subscription: unknown,
  payload: unknown,
  options: Partial<Record<keyof SendWebPushOptions, unknown>> = {},
): Promise<WebPushError> {
  const service = createPushService(created);
  const error: unknown = await sendWebPush(
    subscription as WebPushSubscription,
    payload as string,
    { vapid, fetch: service.fetch, ...options } as SendWebPushOptions,
  ).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(service.requests).toHaveLength(0);
  if (!(error instanceof WebPushError)) throw new Error('The call was not refused');
  return error;
}

describe('a sent message', () => {
  test('is a POST a subscriber can decrypt, with the headers of RFC 8030', async () => {
    const { subscription, decrypt } = createSubscriber();
    const service = createPushService(created);

    const result = await sendWebPush(subscription, 'Water the plants', {
      vapid,
      fetch: service.fetch,
    });

    expect(result).toEqual({ outcome: 'delivered' });
    expect(service.requests).toHaveLength(1);
    const [request] = service.requests;
    expect(request?.url).toBe(subscription.endpoint);
    expect(request?.init.method).toBe('POST');
    expect(request?.init.redirect).toBe('manual');
    expect(request?.headers.get('Content-Encoding')).toBe('aes128gcm');
    expect(request?.headers.get('TTL')).toBe('86400');
    expect(request?.headers.has('Urgency')).toBe(false);
    expect(request?.headers.has('Topic')).toBe(false);
    expect(decrypt(request!.body).toString()).toBe('Water the plants');
  });

  test('carries the time to live, urgency and topic it was given', async () => {
    const { subscription } = createSubscriber();
    const service = createPushService(created);

    await sendWebPush(subscription, 'x', {
      vapid,
      timeToLiveSeconds: 0,
      urgency: 'high',
      topic: 'reminder_1',
      fetch: service.fetch,
    });

    const headers = service.requests[0]?.headers;
    expect([headers?.get('TTL'), headers?.get('Urgency'), headers?.get('Topic')]).toEqual([
      '0',
      'high',
      'reminder_1',
    ]);
  });

  test('is signed with a VAPID token the public key verifies', async () => {
    const { subscription } = createSubscriber('https://Push.Example.NET:443/push/abc?token=1');
    const service = createPushService(created);
    const before = Math.floor(Date.now() / 1000);

    await sendWebPush(subscription, 'x', { vapid, fetch: service.fetch });

    const authorization = service.requests[0]?.headers.get('Authorization') ?? '';
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization);
    const [, header = '', claims = '', signature = '', key = ''] = match ?? [];
    expect(key).toBe(vapid.publicKey);
    const decoded = (segment: string) =>
      JSON.parse(Buffer.from(segment, 'base64url').toString()) as Record<string, unknown>;
    expect(decoded(header)).toEqual({ typ: 'JWT', alg: 'ES256' });
    const { exp, ...rest } = decoded(claims);
    expect(rest).toEqual({ aud: 'https://push.example.net', sub: 'mailto:push@example.com' });
    expect(exp as number).toBeGreaterThan(before);
    expect(exp as number).toBeLessThanOrEqual(before + 86_400);
    const publicKey = await crypto.subtle.importKey(
      'raw',
      Buffer.from(key, 'base64url'),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        Buffer.from(signature, 'base64url'),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
    ).toBe(true);
  });

  test('takes neither a salt nor a sender key from the caller', async () => {
    const { subscription } = createSubscriber();
    const service = createPushService(created);
    const salt = new Uint8Array(16);
    const injected = {
      vapid,
      fetch: service.fetch,
      salt,
      keys: { salt },
      senderPrivateKey: 'x',
    } as SendWebPushOptions;

    await sendWebPush(subscription, 'x', injected);
    await sendWebPush(subscription, 'x', injected);

    const [first, second] = service.requests.map((request) => ({
      salt: request.body.subarray(0, 16).toString('hex'),
      senderKey: request.body.subarray(21, 86).toString('hex'),
    }));
    expect(first?.salt).not.toBe(Buffer.from(salt).toString('hex'));
    expect(first?.salt).not.toBe(second?.salt);
    expect(first?.senderKey).not.toBe(second?.senderKey);
  });

  test('is built from the input as it was when the call was made', async () => {
    const subscriber = createSubscriber();
    const { subscription } = subscriber;
    const service = createPushService(created);
    const other = createPushService(created);
    const payload = new TextEncoder().encode('original');
    const options: SendWebPushOptions = {
      vapid: { ...vapid },
      topic: 'original',
      fetch: service.fetch,
    };
    const endpoint = subscription.endpoint;
    const keys = { ...subscription.keys };

    const sending = sendWebPush(subscription, payload, options);
    payload.fill(0);
    subscription.endpoint = 'https://127.0.0.1/';
    subscription.keys.p256dh = 'changed';
    subscription.keys.auth = 'changed';
    options.vapid.publicKey = 'changed';
    options.vapid.privateKey = 'changed';
    options.vapid.subject = 'changed';
    options.topic = 'changed';
    options.fetch = other.fetch;

    expect(await sending).toEqual({ outcome: 'delivered' });
    expect(other.requests).toHaveLength(0);
    expect(service.requests[0]?.url).toBe(endpoint);
    expect(service.requests[0]?.headers.get('Topic')).toBe('original');
    expect(service.requests[0]?.headers.get('Authorization')).toEndWith(`k=${vapid.publicKey}`);
    Object.assign(subscription.keys, keys);
    expect(subscriber.decrypt(service.requests[0]!.body).toString()).toBe('original');
  });
});

describe('a request that may never answer', () => {
  test('is retry later once its signal aborts', async () => {
    const controller = new AbortController();
    let received = 0;
    // A server that takes the request and never answers it.
    using server = Bun.serve({
      port: 0,
      fetch: () => {
        received += 1;
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });

    const result = await sendWebPush(createSubscriber().subscription, 'x', {
      vapid,
      signal: controller.signal,
      fetch: (_url, init) => fetch(server.url.href, init),
    });

    expect(result).toEqual({ outcome: 'retry-later' });
    expect(received).toBe(1);
  });

  test('has no signal unless one is given', async () => {
    const service = createPushService(created);
    await sendWebPush(createSubscriber().subscription, 'x', { vapid, fetch: service.fetch });
    expect(service.requests[0]?.init.signal).toBeUndefined();
  });
});

describe('the body of the answer', () => {
  const answering = (cancel: () => Promise<void>) =>
    createPushService(() => new Response(new ReadableStream({ cancel }), { status: 410 }));

  test.each([
    ['never settles', () => new Promise<void>(() => {})],
    ['fails', () => Promise.reject(new Error('the connection dropped'))],
  ])('does not hold the result back when releasing it %s', async (_name, cancel) => {
    let released = 0;
    const service = answering(() => {
      released += 1;
      return cancel();
    });

    const result = await sendWebPush(createSubscriber().subscription, 'x', {
      vapid,
      fetch: service.fetch,
    });

    expect(result).toEqual({ outcome: 'gone', statusCode: 410 });
    expect(released).toBe(1);
  });
});

describe('the payload limit', () => {
  test('is 3993 bytes, and a message that size fills 4096', async () => {
    expect(MAXIMUM_PAYLOAD_BYTES).toBe(3993);
    const { subscription, decrypt } = createSubscriber();
    const service = createPushService(created);
    const payload = new Uint8Array(3993).fill(7);

    await sendWebPush(subscription, payload, { vapid, fetch: service.fetch });

    const body = service.requests[0]!.body;
    expect(body.length).toBe(4096);
    expect(body.readUInt32BE(16)).toBeGreaterThan(payload.length + 1 + 16);
    expect(decrypt(body).equals(Buffer.from(payload))).toBe(true);
  });

  test.each([
    ['one byte more', new Uint8Array(3994)],
    ['one ASCII character more', 'a'.repeat(3994)],
    ['1997 two-byte characters, 3994 bytes', 'é'.repeat(1997)],
  ])('refuses %s', async (_name, payload) => {
    const error = await refusal(createSubscriber().subscription, payload);
    expect(error.code).toBe('payload-too-large');
    expect(error.message).toBe('The payload is 3994 bytes; a push message holds at most 3993');
  });

  test('measures the bytes it copies, whatever the array says its length is', async () => {
    const payload = new Uint8Array(3994);
    Object.defineProperty(payload, 'length', { value: 1 });
    const error = await refusal(createSubscriber().subscription, payload);
    expect(error.code).toBe('payload-too-large');
  });

  test('counts bytes: 1996 two-byte characters fit', async () => {
    const service = createPushService(created);
    await sendWebPush(createSubscriber().subscription, 'é'.repeat(1996), {
      vapid,
      fetch: service.fetch,
    });
    expect(service.requests).toHaveLength(1);
  });
});

describe('untrusted input', () => {
  const valid = createSubscriber().subscription;
  const withKeys = (keys: Partial<Record<'p256dh' | 'auth', unknown>>) => ({
    ...valid,
    keys: { ...valid.keys, ...keys },
  });
  // A point with the right shape that is not on the curve.
  const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');

  test.each([
    ['no subscription', undefined],
    ['no keys', { endpoint: valid.endpoint }],
    ['a short public key', withKeys({ p256dh: 'BAAA' })],
    ['a public key off the curve', withKeys({ p256dh: offCurve })],
    ['a padded authentication secret', withKeys({ auth: `${valid.keys.auth}==` })],
    ['a short authentication secret', withKeys({ auth: 'AAAA' })],
  ])('refuses %s', async (_name, subscription) => {
    const error = await refusal(subscription, 'x');
    expect(error.code).toBe('invalid-subscription');
  });

  test.each([
    ['a number as the payload', 7, {}, 'invalid-payload'],
    ['a negative time to live', 'x', { timeToLiveSeconds: -1 }, 'invalid-option'],
    ['a fractional time to live', 'x', { timeToLiveSeconds: 1.5 }, 'invalid-option'],
    ['an unknown urgency', 'x', { urgency: 'urgent' }, 'invalid-option'],
    ['an empty topic', 'x', { topic: '' }, 'invalid-option'],
    ['a topic of 33 characters', 'x', { topic: 'a'.repeat(33) }, 'invalid-option'],
    ['a topic with a line break', 'x', { topic: 'a\r\nb' }, 'invalid-option'],
    ['a fetch that is not a function', 'x', { fetch: 'no' }, 'invalid-option'],
    ['no `vapid` option', 'x', { vapid: undefined }, 'invalid-option'],
    ['a signal that is not an AbortSignal', 'x', { signal: {} }, 'invalid-option'],
  ])('refuses %s', async (_name, payload, options, code) => {
    const error = await refusal(valid, payload, options);
    expect(error.code).toBe(code as WebPushError['code']);
  });

  test.each([
    ['a public key of the wrong length', { publicKey: 'BAAA' }, 'invalid-vapid-keys'],
    ['a short private key', { privateKey: 'AAAA' }, 'invalid-vapid-keys'],
    [
      'a private key outside the curve order',
      { privateKey: '_'.repeat(42) + '8' },
      'invalid-vapid-keys',
    ],
    ['a subject that is not a URI', { subject: 'push@example.com' }, 'invalid-option'],
  ])('refuses %s without repeating a key', async (_name, change, code) => {
    const changed = { ...vapid, ...change };
    const error = await refusal(valid, 'x', { vapid: changed });
    expect(error.code).toBe(code as WebPushError['code']);
    expect(error.cause).toBeUndefined();
    const text = `${error.message}\n${error.stack}`;
    expect(text.includes(changed.privateKey)).toBe(false);
    expect(text.includes(vapid.privateKey)).toBe(false);
  });

  test('refuses an endpoint and a payload without repeating either', async () => {
    const endpoint = 'https://127.0.0.1/push/secret-capability';
    const refusedEndpoint = await refusal({ ...valid, endpoint }, 'private reminder');
    const tooLarge = await refusal(valid, 'private reminder '.repeat(300));
    for (const error of [refusedEndpoint, tooLarge]) {
      expect(error.cause).toBeUndefined();
      const text = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      expect(text).not.toContain('secret-capability');
      expect(text).not.toContain('private reminder');
      expect(text).not.toContain(valid.keys.p256dh);
      expect(text).not.toContain(valid.keys.auth);
    }
  });
});
