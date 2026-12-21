import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, it } from 'bun:test';
import { chunksOf, createFakeProvider, type WireEvent } from './testing.ts';

async function collect(stream: AsyncIterable<WireEvent>): Promise<WireEvent[]> {
  const events: WireEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const never = new AbortController().signal;

describe('the fake provider', () => {
  it('counts a call when it is made, attributes it to its credential and never echoes the request', async () => {
    const provider = createFakeProvider();
    provider.registerCredential('key-one', 'account-one');
    provider.registerCredential('key-two', 'account-two');
    const first = collect(
      provider.wire.stream({
        credential: 'key-one',
        billing: 'plan',
        input: 'abc def',
        signal: never,
      }),
    );
    expect(provider.dispatchCount()).toBe(1);
    expect(await first).toEqual([
      { type: 'text', text: 'cba' },
      { type: 'text', text: 'fed' },
      { type: 'end', accountId: 'account-one', billing: 'plan' },
    ]);
    await collect(
      provider.wire.stream({
        credential: 'key-two',
        billing: 'api-key',
        input: 'x',
        signal: never,
      }),
    );
    expect(provider.calls.map((call) => [call.accountId, call.billing, call.completed])).toEqual([
      ['account-one', 'plan', true],
      ['account-two', 'api-key', true],
    ]);
    expect(chunksOf('abc def')).toEqual(['cba', 'fed']);
  });

  it('rejects a credential it does not know, and attributes a call without one to the local runtime', async () => {
    const provider = createFakeProvider();
    const unknown = await rejectionOf(
      collect(
        provider.wire.stream({ credential: 'nope', billing: 'api-key', input: 'a', signal: never }),
      ),
    );
    expect(unknown).toMatchObject({ code: 'reauthorize' });
    const local = await collect(
      provider.wire.stream({ credential: undefined, billing: 'none', input: 'a', signal: never }),
    );
    expect(local.at(-1)).toEqual({ type: 'end', accountId: 'local-device', billing: 'none' });
    expect(provider.calls[0]?.accountId).toBeNull();
  });

  it('runs a barrier before the chunk it names, and a failure at its chunk, in the same order every time', async () => {
    const order: string[] = [];
    const provider = createFakeProvider();
    provider.registerCredential('key', 'account');
    provider.atBarrier(0, 1, () => order.push('barrier'));
    provider.failAt({ call: 0, chunk: 2, code: 'transient' });
    const seen: string[] = [];
    const failure = await rejectionOf(
      (async () => {
        for await (const event of provider.wire.stream({
          credential: 'key',
          billing: 'plan',
          input: 'one two three',
          signal: never,
        })) {
          if (event.type === 'text') {
            seen.push(event.text);
            order.push(event.text);
          }
        }
      })(),
    );
    expect(failure).toMatchObject({ code: 'transient' });
    expect(order).toEqual(['eno', 'barrier', 'owt']);
    expect(seen).toEqual(['eno', 'owt']);
  });

  it('observes an abort raised at a barrier and stops sending', async () => {
    const provider = createFakeProvider();
    provider.registerCredential('key', 'account');
    const controller = new AbortController();
    provider.atBarrier(0, 1, () => controller.abort());
    const events = await collect(
      provider.wire.stream({
        credential: 'key',
        billing: 'plan',
        input: 'one two three',
        signal: controller.signal,
      }),
    );
    expect(events).toEqual([{ type: 'text', text: 'eno' }, { type: 'aborted' }]);
    expect(provider.calls[0]).toMatchObject({ aborted: true, completed: false });
  });

  it('echoes the credential in a failure message only when told to, so a leak is testable', async () => {
    const provider = createFakeProvider();
    provider.registerCredential('key-canary', 'account');
    provider.failAt({ chunk: 0, code: 'transient', echoCredential: true });
    const error: unknown = await collect(
      provider.wire.stream({
        credential: 'key-canary',
        billing: 'plan',
        input: 'a',
        signal: never,
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('key-canary');
  });

  it('counts discoveries by account and refuses an account it has no catalog for', async () => {
    const provider = createFakeProvider();
    provider.setCatalog('account-one', { models: [], health: 'healthy' });
    expect(await provider.wire.discover({ accountId: 'account-one' })).toEqual({
      models: [],
      health: 'healthy',
    });
    expect(await rejectionOf(provider.wire.discover({ accountId: 'account-two' }))).toMatchObject({
      code: 'reauthorize',
    });
    expect(provider.discoveries).toEqual(['account-one', 'account-two']);
  });
});
