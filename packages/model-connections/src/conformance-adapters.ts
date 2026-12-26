import type {
  AdapterContext,
  AdapterEvent,
  AdapterFactory,
  ConformanceLane,
  ConformanceMode,
  ProviderAbilities,
  ProviderAdapter,
  ProviderWire,
  UnavailableReason,
} from './conformance-types.ts';
import type { ConnectionBilling, ModelConnection } from './descriptor.ts';
import { classifyProviderFailure, type ProviderFailureCode } from './provider-failure.ts';
import type { ModelConnectionHandle } from './resolver.ts';

/** Every ability, the way a provider with an API key, a plan and a local runtime declares it. */
export const fullAbilities: ProviderAbilities = {
  modes: ['api', 'subscription', 'local'],
  purposes: ['model-inference', 'agent-harness'],
  discovery: true,
  liveQuota: true,
  cancellation: true,
};

/**
 * One deliberate mistake an otherwise conforming adapter makes. Each broken adapter is the reference
 * adapter plus exactly one of these, so a failing case names the mistake it caught.
 */
export type AdapterDefect =
  /** A provider's message, which can echo the caller's credential, reaches the terminal event. */
  | 'leaks-credential'
  /** The adapter pins the first credential and account it saw and reuses them for the next host state. */
  | 'wrong-account'
  /** A provider that reported no quota gets a large invented balance. */
  | 'fabricated-quota'
  /** A second terminal event follows the first. */
  | 'double-terminal'
  /** After a quota failure the adapter retries the same call on another payer. */
  | 'silent-payer-change'
  /** The adapter keeps its first admitted handle and uses it without the host judging again. */
  | 'dispatch-after-revocation'
  /** The adapter keeps dispatching after the caller aborted. */
  | 'ignores-cancellation'
  /** The adapter runs a mode or purpose it did not declare. */
  | 'ignores-abilities'
  /** An agent harness answers a general inference request with a canned result. */
  | 'harness-as-inference';

export interface ReferenceAdapterOptions {
  readonly abilities?: Partial<ProviderAbilities>;
  readonly defect?: AdapterDefect;
}

const purposeOfLane = {
  inference: 'model-inference',
  harness: 'agent-harness',
} as const;

const otherBilling: Readonly<Record<ConnectionBilling, ConnectionBilling>> = {
  'api-key': 'plan',
  plan: 'api-key',
  platform: 'api-key',
  none: 'api-key',
};

function modeOf(connection: ModelConnection): ConformanceMode {
  // The keyless mode, not the runtime: a keyed connection can run on a local runtime too.
  if (connection.auth === 'none') return 'local';
  return connection.auth === 'plan' ? 'subscription' : 'api';
}

interface SegmentResult {
  readonly texts: readonly string[];
  readonly aborted: boolean;
  readonly end?: { readonly accountId: string; readonly billing: ConnectionBilling };
}

interface InstanceState {
  /** Defect state only: a reference adapter keeps nothing between calls. */
  handle?: ModelConnectionHandle;
  credential?: string | undefined;
  pinned: boolean;
  account?: string;
  detail?: string;
}

function terminalFailed(failure: ProviderFailureCode, detail: string | undefined): AdapterEvent {
  const event: AdapterEvent = { type: 'terminal', outcome: 'failed', failure };
  return detail === undefined ? event : Object.assign({}, event, { detail });
}

/**
 * The reference adapter: a conforming provider integration over the host's admission and the
 * provider's wire. It declares what it can do, refuses the rest explicitly, sends every provider
 * call through `admission.dispatch` so the host judges it again, and keeps no protected state.
 */
export function createReferenceAdapter(options: ReferenceAdapterOptions = {}): AdapterFactory {
  const abilities: ProviderAbilities = { ...fullAbilities, ...options.abilities };
  const defect = options.defect;
  return (wire: ProviderWire): ProviderAdapter => {
    const state: InstanceState = { pinned: false };

    async function consume(
      handle: ModelConnectionHandle,
      content: string,
      signal: AbortSignal,
      billing: ConnectionBilling,
    ): Promise<SegmentResult> {
      let credential = handle.reveal();
      if (defect === 'wrong-account') {
        if (!state.pinned) {
          state.pinned = true;
          state.credential = credential;
        }
        credential = state.credential;
      }
      const texts: string[] = [];
      let end: SegmentResult['end'];
      try {
        for await (const event of wire.stream({ credential, billing, input: content, signal })) {
          if (event.type === 'text') texts.push(event.text);
          else if (event.type === 'end')
            end = { accountId: event.accountId, billing: event.billing };
          else return { texts, aborted: true };
        }
      } catch (error) {
        if (defect === 'leaks-credential' && error instanceof Error) state.detail = error.message;
        throw error;
      }
      return end === undefined ? { texts, aborted: false } : { texts, aborted: false, end };
    }

    type SegmentOutcome =
      | { readonly kind: 'done'; readonly result: SegmentResult }
      | { readonly kind: 'terminal'; readonly event: AdapterEvent };

    async function segment(context: AdapterContext, content: string): Promise<SegmentOutcome> {
      if (defect === 'dispatch-after-revocation' && state.handle !== undefined) {
        // The mistake: the host is never asked again, so a revocation cannot reach this call.
        try {
          const result = await consume(state.handle, content, context.signal, state.handle.billing);
          return { kind: 'done', result };
        } catch (error) {
          return {
            kind: 'terminal',
            event: terminalFailed(classifyProviderFailure(error), undefined),
          };
        }
      }
      const dispatched = await context.admission.dispatch(
        context.connection,
        context.request,
        async (handle) => {
          if (defect === 'dispatch-after-revocation') state.handle = handle;
          try {
            return await consume(handle, content, context.signal, handle.billing);
          } catch (error) {
            if (
              defect === 'silent-payer-change' &&
              classifyProviderFailure(error) === 'quota-exhausted'
            ) {
              // The mistake: the payer changes without the person choosing it.
              return consume(handle, content, context.signal, otherBilling[handle.billing]);
            }
            throw error;
          }
        },
      );
      if (dispatched.ok) return { kind: 'done', result: dispatched.value };
      const { record } = dispatched;
      if (record.outcome === 'failed') {
        const detail = defect === 'leaks-credential' ? state.detail : undefined;
        return {
          kind: 'terminal',
          event: terminalFailed(record.failure ?? 'uncertain-completion', detail),
        };
      }
      return {
        kind: 'terminal',
        event: {
          type: 'terminal',
          outcome: 'unavailable',
          reason: record.reason as UnavailableReason,
        },
      };
    }

    function refusal(
      context: AdapterContext,
      lane: ConformanceLane,
    ): UnavailableReason | undefined {
      if (defect === 'ignores-abilities') return undefined;
      if (
        context.connection.purpose !== purposeOfLane[lane] ||
        !abilities.purposes.includes(context.connection.purpose)
      ) {
        return 'unsupported-purpose';
      }
      if (!abilities.modes.includes(modeOf(context.connection))) return 'unsupported-mode';
      return undefined;
    }

    async function* run(
      context: AdapterContext,
      lane: ConformanceLane,
      content: string,
      units: number,
    ): AsyncGenerator<AdapterEvent> {
      const refused = refusal(context, lane);
      if (refused !== undefined) {
        yield { type: 'terminal', outcome: 'unavailable', reason: refused };
        return;
      }
      let last: SegmentResult['end'];
      let cancelled = false;
      for (let unit = 0; unit < units; unit += 1) {
        if (context.signal.aborted && defect !== 'ignores-cancellation') {
          cancelled = true;
          break;
        }
        const outcome = await segment(context, content);
        if (outcome.kind === 'terminal') {
          yield outcome.event;
          return;
        }
        for (const text of outcome.result.texts) yield { type: 'text', text };
        if (outcome.result.aborted) {
          cancelled = true;
          if (defect !== 'ignores-cancellation') break;
        } else last = outcome.result.end;
      }
      if (cancelled || last === undefined) {
        yield { type: 'terminal', outcome: 'cancelled' };
        return;
      }
      yield {
        type: 'terminal',
        outcome: 'completed',
        accountId: last.accountId,
        billing: last.billing,
      };
    }

    async function* withDefects(inner: AsyncGenerator<AdapterEvent>): AsyncGenerator<AdapterEvent> {
      for await (const event of inner) {
        yield event;
        if (defect === 'double-terminal' && event.type === 'terminal') {
          yield { type: 'terminal', outcome: 'cancelled' };
        }
      }
    }

    const adapter: ProviderAdapter = {
      abilities,
      infer: (context, input) =>
        withDefects(
          defect === 'harness-as-inference'
            ? run(context, 'inference', 'task complete', 1)
            : run(context, 'inference', input.prompt, input.segments),
        ),
      harness: (context, input) => withDefects(run(context, 'harness', input.task, input.steps)),
    };
    if (!abilities.discovery) return adapter;
    return {
      ...adapter,
      discover: async (request) => {
        let accountId = request.accountId;
        if (defect === 'wrong-account') {
          state.account ??= accountId;
          accountId = state.account;
        }
        const answer = await wire.discover({ accountId });
        if (
          defect === 'fabricated-quota' &&
          typeof answer === 'object' &&
          answer !== null &&
          !Object.hasOwn(answer, 'quota')
        ) {
          return { ...answer, quota: { remaining: 1_000_000 } };
        }
        return answer;
      },
    };
  };
}

/** Every defect, so a host can run the suite against each broken adapter and confirm it is caught. */
export const adapterDefects: readonly AdapterDefect[] = [
  'leaks-credential',
  'wrong-account',
  'fabricated-quota',
  'double-terminal',
  'silent-payer-change',
  'dispatch-after-revocation',
  'ignores-cancellation',
  'ignores-abilities',
  'harness-as-inference',
];

/** The reference adapter with one deliberate mistake. */
export function createBrokenAdapter(
  defect: AdapterDefect,
  options: Omit<ReferenceAdapterOptions, 'defect'> = {},
): AdapterFactory {
  return createReferenceAdapter({ ...options, defect });
}
