import { beforeAll, describe, expect, test } from 'bun:test';
import { ACCEPTED_ENDPOINTS, REFUSED_ENDPOINTS } from './endpoint.test-support.ts';
import { parseEndpoint } from './endpoint.ts';
import { sendWebPush, type SendWebPushOptions } from './index.ts';
import { createPushService, createSubscriber, createVapid } from './subscriber.test-support.ts';

let vapid: SendWebPushOptions['vapid'];
beforeAll(async () => {
  vapid = await createVapid();
});

/** What a send to `endpoint` requested, and the error code it was refused with. */
async function sendTo(endpoint: string) {
  const service = createPushService(() => new Response(null, { status: 201 }));
  const code = await sendWebPush(createSubscriber(endpoint).subscription, 'x', {
    vapid,
    fetch: service.fetch,
  }).then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );
  return { code, urls: service.requests.map((request) => request.url) };
}

describe('a refused endpoint gets no request', () => {
  for (const [reason, endpoints] of Object.entries(REFUSED_ENDPOINTS)) {
    test.each([...endpoints])(`${reason}: %s`, async (endpoint) => {
      expect(await sendTo(endpoint)).toEqual({ code: 'endpoint-refused', urls: [] });
    });
  }
});

describe('an accepted endpoint is requested as it was judged', () => {
  test.each([...ACCEPTED_ENDPOINTS])('%s', async (endpoint) => {
    expect(await sendTo(endpoint)).toEqual({ code: undefined, urls: [new URL(endpoint).href] });
  });
});

test('refuses a numeric host that a parser without IPv4 normalization would hand over', () => {
  // A Worker on an old compatibility date keeps the host as written.
  const original = globalThis.URL;
  for (const hostname of ['127.1', '0x7f000001', '2130706433', '0177.0.0.1']) {
    globalThis.URL = class {
      protocol = 'https:';
      username = '';
      password = '';
      hostname = hostname;
    } as unknown as typeof URL;
    try {
      expect(() => parseEndpoint('https://ignored.example/')).toThrow('public host');
    } finally {
      globalThis.URL = original;
    }
  }
});
