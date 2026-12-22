/**
 * COR-2273: a hosted caller's token, membership and role are judged after its body has arrived.
 * Each case holds the body back, changes the caller, then sends the rest, and reads the setting the
 * write would have changed.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import {
  closeHostedFixtures,
  PUBLIC_ORIGIN,
  startHostedHost,
  statusOf,
} from './hosted-access.test-support.ts';

afterEach(closeHostedFixtures);

type Fixture = Awaited<ReturnType<typeof startHostedHost>>;

/**
 * How many times the directory is read before a `/bureau/jsonrpc` body is: the host's gate and the
 * Bureau's handler. The barrier below waits for the last of them, so that the change under test
 * lands after the caller was admitted. A number too high waits for ever.
 */
const READS_BEFORE_THE_BODY = 4;

const HEADERS = { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' };

const update = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'bureau.settings.update',
  params: { patch: { 'logs.maximumLinesPerRun': 777 }, expectedRevision: 0 },
});

async function sendInParts({ request, members }: Fixture, token: string, meanwhile: () => void) {
  const admitted = Promise.withResolvers<void>();
  const rest = Promise.withResolvers<void>();
  const get = members.get.bind(members);
  let reads = 0;
  spyOn(members, 'get').mockImplementation((actorId) => {
    reads += 1;
    if (reads === READS_BEFORE_THE_BODY) admitted.resolve();
    return get(actorId);
  });
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(update.slice(0, 20)));
      await rest.promise;
      controller.enqueue(encoder.encode(update.slice(20)));
      controller.close();
    },
  });
  const answered = request('/bureau/jsonrpc', token, { method: 'POST', headers: HEADERS, body });
  await admitted.promise;
  meanwhile();
  rest.resolve();
  return answered;
}

const storedRevision = async ({ host }: Fixture) => {
  const settings = await host.bureau.settings.get();
  return settings.revision;
};

const losses: readonly [string, (fixture: Fixture) => void][] = [
  ['is removed', ({ members }) => void members.delete('administrator')],
  [
    'is demoted',
    ({ members }) =>
      void members.set('administrator', {
        ...members.get('administrator')!,
        capabilities: ['workspace:use'],
      }),
  ],
  ["'s token expires", ({ clock }) => void (clock.time += 601_000)],
];

describe('an administrator whose body is still arriving', () => {
  test.each(losses)('changes nothing when it %s', async (_name, lose) => {
    const fixture = await startHostedHost();
    const token = await fixture.token('administrator');
    const response = await sendInParts(fixture, token, () => lose(fixture));
    expect(await statusOf(Promise.resolve(response))).toBe(403);
    expect(await storedRevision(fixture)).toBe(0);
  });

  test('has its change stored while nothing about it changes', async () => {
    const fixture = await startHostedHost();
    const token = await fixture.token('administrator');
    const response = await sendInParts(fixture, token, () => {});
    expect(await statusOf(Promise.resolve(response))).toBe(200);
    expect(await storedRevision(fixture)).toBe(1);
  });

  test('is refused with no token while its body is still held back', async () => {
    const { request } = await startHostedHost();
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(update.slice(0, 20))),
    });
    const answered = request('/bureau/jsonrpc', undefined, {
      method: 'POST',
      headers: HEADERS,
      body,
    });
    expect(await statusOf(answered)).toBe(401);
  });
});
