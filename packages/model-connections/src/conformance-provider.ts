import type { ProviderWire, WireCall, WireEvent } from './conformance-types.ts';
import type { ConnectionBilling } from './descriptor.ts';
import { ProviderFailure, type ProviderFailureCode } from './provider-failure.ts';

/** The account a call without a credential belongs to: a local runtime's own. */
export const localAccountId = 'local-device';

/** One call the fake provider received. Nothing here is request content or a credential. */
export interface FakeProviderCall {
  /** The order in which the provider received it, from zero. */
  readonly index: number;
  /** The account the provider attributed the call to, or `null` for a credential it does not know. */
  readonly accountId: string | null;
  /** The payer the caller asked for. */
  readonly billing: ConnectionBilling;
  readonly aborted: boolean;
  readonly completed: boolean;
}

export interface InjectedFailure {
  /** The call to fail, from zero; every call when omitted. */
  readonly call?: number;
  /** The chunk to fail before, from zero. */
  readonly chunk: number;
  readonly code: ProviderFailureCode;
  /** Put the caller's credential in the thrown message, as a provider that echoes a rejected key does. */
  readonly echoCredential?: boolean;
}

export interface FakeProvider {
  readonly wire: ProviderWire;
  readonly calls: readonly FakeProviderCall[];
  /** The number of calls the provider received. */
  dispatchCount(): number;
  /** The accounts discovery asked about, in order. */
  readonly discoveries: readonly string[];
  /** Teach the provider that a credential belongs to an account. */
  registerCredential(secret: string, accountId: string): void;
  /** Set the raw discovery answer for an account, or `undefined` for none. */
  setCatalog(accountId: string, answer: unknown): void;
  failAt(failure: InjectedFailure): void;
  /**
   * Run `action` synchronously before chunk `chunk` of call `call` is sent (the chunk after the
   * last is the end of the call). A barrier is how a test changes the host's state, or aborts, at
   * one exact point of a stream, with no timer and no turn counting.
   */
  atBarrier(call: number, chunk: number, action: () => void): void;
}

/** The text a chunk of a call carries: each word of the input, reversed, so no request text is echoed. */
export function chunksOf(input: string): readonly string[] {
  return input
    .split(' ')
    .filter((word) => word.length > 0)
    .map((word) => word.split('').toReversed().join(''));
}

/** A controllable provider with no network and no account. */
export function createFakeProvider(): FakeProvider {
  const credentials = new Map<string, string>();
  const catalogs = new Map<string, unknown>();
  const failures: InjectedFailure[] = [];
  const barriers: { call: number; chunk: number; action: () => void }[] = [];
  const records: {
    index: number;
    accountId: string | null;
    billing: ConnectionBilling;
    aborted: boolean;
    completed: boolean;
  }[] = [];
  const discoveries: string[] = [];

  function failureFor(call: WireCall, index: number, chunk: number): Error | undefined {
    const match = failures.find(
      (failure) =>
        failure.chunk === chunk && (failure.call === undefined || failure.call === index),
    );
    if (match === undefined) return undefined;
    const message = match.echoCredential
      ? `provider rejected Bearer ${call.credential ?? ''}`
      : 'provider failure';
    return Object.assign(new Error(message), { code: match.code });
  }

  async function* run(call: WireCall, record: (typeof records)[number]): AsyncGenerator<WireEvent> {
    if (record.accountId === null) throw new ProviderFailure('reauthorize');
    const chunks = chunksOf(call.input);
    for (let chunk = 0; chunk <= chunks.length; chunk += 1) {
      for (const barrier of barriers) {
        if (barrier.call === record.index && barrier.chunk === chunk) barrier.action();
      }
      if (call.signal.aborted) {
        record.aborted = true;
        yield { type: 'aborted' };
        return;
      }
      const failure = failureFor(call, record.index, chunk);
      if (failure !== undefined) throw failure;
      const text = chunks[chunk];
      if (text === undefined) break;
      yield { type: 'text', text };
    }
    record.completed = true;
    yield { type: 'end', accountId: record.accountId, billing: call.billing };
  }

  const wire: ProviderWire = {
    stream(call) {
      const accountId =
        call.credential === undefined ? localAccountId : (credentials.get(call.credential) ?? null);
      const record = {
        index: records.length,
        accountId,
        billing: call.billing,
        aborted: false,
        completed: false,
      };
      // Counted when the call is made, whether or not the caller ever reads the stream.
      records.push(record);
      return run(call, record);
    },
    async discover({ accountId }) {
      discoveries.push(accountId);
      if (!catalogs.has(accountId)) throw new ProviderFailure('reauthorize');
      return structuredClone(catalogs.get(accountId));
    },
  };

  return {
    wire,
    calls: records,
    dispatchCount: () => records.length,
    discoveries,
    registerCredential: (secret, accountId) => void credentials.set(secret, accountId),
    setCatalog: (accountId, answer) => void catalogs.set(accountId, answer),
    failAt: (failure) => void failures.push(failure),
    atBarrier: (call, chunk, action) => void barriers.push({ call, chunk, action }),
  };
}
