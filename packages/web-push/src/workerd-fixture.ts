/** The Worker the workerd tests drive: it sends from inside the isolate and reports the result. */

import { REFUSED_ENDPOINTS } from './endpoint.test-support.ts';
import { generateVapidKeys } from './generate-keys.ts';
import { sendWebPush, type SendWebPushOptions, type WebPushSubscription } from './index.ts';
import { encryptRfcExample, RFC_8291 } from './rfc8291.test-support.ts';

export type Scenario =
  /** An injected `fetch` answers with this status. */
  | { kind: 'answer'; status: number; retryAfter?: string }
  /** An injected `fetch` rejects with an error that names the endpoint and a key. */
  | { kind: 'failure' }
  /** The platform `fetch`, left to the default or passed in as the option. */
  | { kind: 'platform'; passed: boolean }
  /** The platform `fetch`, to a service that never answers, with a signal that aborts. */
  | { kind: 'abort' }
  | { kind: 'refusals' }
  | { kind: 'rfc' };

const subscription: WebPushSubscription = {
  endpoint: 'https://push.example.net/push/secret-capability',
  keys: { p256dh: RFC_8291.receiverPublicKey, auth: RFC_8291.authenticationSecret },
};

async function run(scenario: Scenario): Promise<unknown> {
  if (scenario.kind === 'rfc') return { body: await encryptRfcExample() };
  const vapid = { ...(await generateVapidKeys()), subject: 'https://push.example.com' };
  if (scenario.kind === 'refusals') {
    let requests = 0;
    const accepted: string[] = [];
    for (const endpoint of Object.values(REFUSED_ENDPOINTS).flat()) {
      try {
        await sendWebPush({ ...subscription, endpoint }, 'x', {
          vapid,
          fetch: async () => {
            requests += 1;
            return new Response(null, { status: 201 });
          },
        });
        accepted.push(endpoint);
      } catch {
        // Refused, which is what every one of these must be.
      }
    }
    return { requests, accepted };
  }
  const options: SendWebPushOptions = { vapid };
  if (scenario.kind === 'abort') {
    // The delay only has to end: the service never answers, however long it is.
    options.signal = AbortSignal.timeout(250);
  } else if (scenario.kind === 'platform') {
    if (scenario.passed) options.fetch = fetch;
  } else if (scenario.kind === 'failure') {
    options.fetch = async () => {
      throw new Error(`connection to ${subscription.endpoint} failed`);
    };
  } else {
    options.fetch = async () =>
      // A 204 takes no body.
      new Response(scenario.status === 204 ? null : 'ignored', {
        status: scenario.status,
        headers: scenario.retryAfter === undefined ? {} : { 'Retry-After': scenario.retryAfter },
      });
  }
  return sendWebPush(subscription, 'x', options);
}

export default {
  async fetch(request: Request): Promise<Response> {
    return Response.json(await run(await request.json()));
  },
};
