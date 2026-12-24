/**
 * What an adapter needs to run the conformance suite over a real provider connection: the suite's
 * wire answered as the provider's own HTTP stream, so the integration's SDK, headers, parsing and
 * admission all run for real and only the network is fake.
 */
import type {
  AdapterContext,
  AdapterEvent,
  AdapterFactory,
  ProviderWire,
  UnavailableReason,
  WireCall,
  WireEvent,
} from './conformance-types.ts';
import type { ConnectionBilling } from './descriptor.ts';
import type { DiscoveryProviderRequest } from './discovery.ts';
import { classifyProviderFailure, type ProviderFailureCode } from './provider-failure.ts';

/** The provider's stream format: what it sends to open, per chunk of text, to close and to fail. */
export interface WireFrames {
  readonly start: string;
  text(text: string): string;
  readonly end: string;
  /** A failure reported inside a stream that has begun. */
  error(status: number): string;
}

/** Who the wire said it served. */
export type WireEnd = { readonly accountId: string; readonly billing: ConnectionBilling };

const statusOfFailure: Readonly<Record<ProviderFailureCode, number>> = {
  reauthorize: 401,
  'runtime-unavailable': 503,
  'account-changed': 403,
  'operation-denied': 403,
  'quota-exhausted': 429,
  transient: 503,
  'uncertain-completion': 500,
};

/**
 * Answers one HTTP request of a provider from the suite's wire. A failure before the first chunk is
 * an HTTP status; a later one is the provider's own error frame.
 */
export async function answerFromWire(
  wire: ProviderWire,
  call: WireCall,
  frames: WireFrames,
  onEnd: (end: WireEnd) => void,
): Promise<Response> {
  const events = wire.stream(call)[Symbol.asyncIterator]();
  let pending: IteratorResult<WireEvent> | undefined;
  try {
    pending = await events.next();
  } catch (error) {
    // A provider that repeats the key it rejects, as a real error body can.
    const message = error instanceof Error ? error.message : '';
    return new Response(JSON.stringify({ error: { message } }), {
      status: statusOfFailure[classifyProviderFailure(error)],
      headers: { 'content-type': 'application/json' },
    });
  }
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(frames.start));
    },
    async pull(controller) {
      try {
        const next = pending ?? (await events.next());
        pending = undefined;
        if (next.done === true) return controller.close();
        const event = next.value;
        if (event.type === 'text') controller.enqueue(encoder.encode(frames.text(event.text)));
        else if (event.type === 'end') {
          onEnd(event);
          controller.enqueue(encoder.encode(frames.end));
          controller.close();
        } else controller.error(new DOMException('The request was aborted.', 'AbortError'));
      } catch (error) {
        const status = statusOfFailure[classifyProviderFailure(error)];
        controller.enqueue(encoder.encode(frames.error(status)));
        controller.close();
      }
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** One provider call of a connection: it streams text to `onText` and reports who it served. */
export type ConnectionSegment = (
  wire: ProviderWire,
  context: AdapterContext,
  prompt: string,
  onText: (text: string) => void,
) => Promise<WireEnd | undefined>;

function terminalFor(error: unknown): AdapterEvent {
  const reason: unknown = Reflect.get(Object(error), 'reason');
  const failure: unknown = Reflect.get(Object(error), 'failure');
  if (reason === 'cancelled') return { type: 'terminal', outcome: 'cancelled' };
  if (typeof failure === 'string') {
    return { type: 'terminal', outcome: 'failed', failure: failure as ProviderFailureCode };
  }
  return {
    type: 'terminal',
    outcome: 'unavailable',
    // The suite's word for a descriptor whose mode the integration does not serve.
    reason: (reason === 'mode-not-supported' ? 'unsupported-mode' : reason) as UnavailableReason,
  };
}

/**
 * An inference adapter for a provider connection that serves API keys, or a local runtime when
 * `mode` is `local`. `discover` is the connection's model listing over the same wire; without it the
 * adapter lists nothing.
 */
export function createConnectionAdapter(
  segment: ConnectionSegment,
  discover?: (wire: ProviderWire, request: DiscoveryProviderRequest) => Promise<unknown>,
  mode: 'api' | 'local' = 'api',
): AdapterFactory {
  return (wire) => ({
    abilities: {
      modes: [mode],
      purposes: ['model-inference'],
      discovery: discover !== undefined,
      liveQuota: false,
      cancellation: true,
    },
    ...(discover === undefined
      ? {}
      : { discover: (request: DiscoveryProviderRequest) => discover(wire, request) }),
    async *infer(context, input) {
      let end: WireEnd | undefined;
      for (let unit = 0; unit < input.segments; unit += 1) {
        const texts: string[] = [];
        try {
          end = await segment(wire, context, input.prompt, (text) => texts.push(text));
        } catch (error) {
          for (const text of texts) yield { type: 'text', text };
          yield terminalFor(error);
          return;
        }
        for (const text of texts) yield { type: 'text', text };
      }
      if (end === undefined) {
        yield { type: 'terminal', outcome: 'failed', failure: 'uncertain-completion' };
        return;
      }
      yield {
        type: 'terminal',
        outcome: 'completed',
        accountId: end.accountId,
        billing: end.billing,
      };
    },
  });
}
