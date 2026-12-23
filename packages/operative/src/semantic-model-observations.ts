/**
 * COR-3232 — revision 2 model observations: one event stream for each provider call.
 *
 * A call key must survive a restart, so it is derived from facts that do. A durable run names each
 * execution of a step by the checkpoint Weft commits before it runs the step's memo, which a redo
 * after a crash commits again, and the run's execution token tells two runs under one id apart. A
 * run held in memory saves nothing, so its observer's own identifier stands in and nothing is ever
 * committed for it.
 *
 * Every event is built once, by the process that made the call. A replayed step calls nothing and
 * emits nothing, so no event identity is ever written twice with different contents.
 *
 * @module semantic-model-observations
 */

import {
  SemanticEventV2Schema,
  type SemanticEventV2,
} from '@lostgradient/backchannel/semantic-events-v2';
import { sha256HexSync } from '@lostgradient/cryptography';
import type { RuntimeServices } from '@lostgradient/lifecycle';

import { isProviderContractError, ProviderError } from './providers/errors';
import type { GenerateContext, GenerateFunction } from './types';

type ModelEvent = Extract<SemanticEventV2, { kind: 'model' }>;
type ModelObservation = ModelEvent['observation'];

/** Where a token count came from. A count with no stated source is exported as `unknown`. */
export type SemanticUsageSource = 'provider-reported' | 'estimated';

/** What Operative tells the host about one provider call. */
export interface SemanticDispatch {
  /** The run that made the call, in the scope the host named. */
  readonly run: Readonly<{ scope: string; id: string }>;
  /** The run step the call belongs to. */
  readonly step: number;
  /** The call's own identity: the same for every observation of one call. */
  readonly dispatch: Readonly<{ streamId: string; observationId: string }>;
  /** Which observation is being described. A failed or succeeded call has ended. */
  readonly phase: 'started' | 'succeeded' | 'failed';
  /** Redacted unless the run's observations include labels. */
  readonly provider: string;
  /** Redacted like `provider`. A succeeded call may carry the model its response named. */
  readonly model: string;
}

/**
 * The host's account of one provider call. Operative copies these members and no others, and drops
 * the observation when the result is not a valid revision 2 event.
 */
export interface SemanticDispatchDescription extends Pick<
  ModelObservation,
  | 'billing'
  | 'purpose'
  | 'senderClaim'
  | 'connection'
  | 'quota'
  | 'charge'
  | 'modeledRetailValue'
  | 'evidence'
> {
  /** Where each of the response's token counts came from. */
  readonly usage?:
    | Readonly<{
        inputTokens?: SemanticUsageSource | undefined;
        outputTokens?: SemanticUsageSource | undefined;
        cachedInputTokens?: SemanticUsageSource | undefined;
      }>
    | undefined;
}

/** Describes one provider call. Answering `undefined` drops the observation. */
export type SemanticDispatchSource = (
  dispatch: SemanticDispatch,
) => SemanticDispatchDescription | undefined | PromiseLike<SemanticDispatchDescription | undefined>;

/** Choosing revision 2: the host's description of each provider call. */
export interface SemanticRevision2Options {
  /** Asked once for each observation of a provider call. */
  readonly describeDispatch: SemanticDispatchSource;
  /** How long a promised description may take before its observation is dropped. Defaults to 5000. */
  readonly deadlineMilliseconds?: number | undefined;
}

/** How a durable run names the current execution of a step; `undefined` when it cannot. */
export type StepExecutionReader = (step: number) => Promise<string | undefined>;

/** The engine reads {@link stepExecutionReader} needs. */
export interface StepExecutionEngine {
  get(runId: string): Promise<{ workflowExecutionToken?: string | undefined } | null>;
  getTimeline(
    runId: string,
  ): Promise<readonly { readonly step: number; readonly operationLabel: string }[]>;
}

/**
 * Names a durable step's latest execution: the run's execution token and the checkpoint the engine
 * committed before it ran the step's `step-<n>` memo.
 */
export function stepExecutionReader(
  engine: StepExecutionEngine,
  runId: string,
): StepExecutionReader {
  return async (step) => {
    const [state, timeline] = await Promise.all([engine.get(runId), engine.getTimeline(runId)]);
    const execution = timeline.findLast((entry) => entry.operationLabel === `step-${step}`);
    if (execution === undefined) return undefined;
    return JSON.stringify([state?.workflowExecutionToken ?? '', execution.step]);
  };
}

/** One provider call that is under way. */
interface ModelCall {
  succeeded(response: unknown): void;
  failed(error: unknown, canceled: boolean): void;
}

const observers = new WeakMap<object, () => ModelCall>();

/**
 * The run's `generate`, reporting each call to the revision 2 observer of this emitter. A run with
 * no such observer gets `generate` back unchanged.
 */
export function observedGenerate(
  emitter: object | undefined,
  generate: GenerateFunction,
): GenerateFunction {
  const begin = emitter === undefined ? undefined : observers.get(emitter);
  if (begin === undefined) return generate;
  return async (context: GenerateContext) => {
    const call = begin();
    try {
      const response = await generate(context);
      call.succeeded(response);
      return response;
    } catch (error) {
      call.failed(error, context.signal?.aborted === true);
      throw error;
    }
  };
}

/** An own data property, so no getter runs and nothing inherited is read. */
function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property !== undefined && Object.hasOwn(property, 'value') ? property.value : undefined;
}

interface Counts {
  readonly prompt: unknown;
  readonly completion: unknown;
  readonly cacheRead: unknown;
  readonly cacheCreation: unknown;
}

function countsOf(carrier: unknown): Counts {
  const usage = own(carrier, 'usage');
  return {
    prompt: own(usage, 'prompt'),
    completion: own(usage, 'completion'),
    cacheRead: own(usage, 'cacheReadTokens'),
    cacheCreation: own(usage, 'cacheCreationTokens'),
  };
}

const unknownCount = { source: 'unknown' } as const;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function tokenCount(value: unknown, source: unknown): ModelObservation['usage']['inputTokens'] {
  const stated = source === 'provider-reported' || source === 'estimated';
  return stated && isCount(value) ? { source, tokens: value } : unknownCount;
}

/**
 * Revision 2 counts every input token, cached ones included, where `TokenUsage.prompt` holds only
 * the fresh ones.
 */
function inputTotal({ prompt, cacheRead = 0, cacheCreation = 0 }: Counts): number | undefined {
  if (!isCount(prompt) || !isCount(cacheRead) || !isCount(cacheCreation)) return undefined;
  return prompt + cacheRead + cacheCreation;
}

function usageFrom(counts: Counts | undefined, sources: unknown): ModelObservation['usage'] {
  return {
    inputTokens: tokenCount(counts && inputTotal(counts), own(sources, 'inputTokens')),
    outputTokens: tokenCount(counts?.completion, own(sources, 'outputTokens')),
    cachedInputTokens: tokenCount(counts?.cacheRead, own(sources, 'cachedInputTokens')),
    reasoningTokens: unknownCount,
  };
}

/**
 * Whether a failed call is known to have failed. A provider error that carries no status, no usage
 * and no mapping verdict says only that nothing came back, so the call may still have run.
 */
function isKnownFailure(error: unknown, canceled: boolean): boolean {
  if (canceled || !(error instanceof ProviderError)) return true;
  return (
    error.statusCode !== undefined || error.usage !== undefined || isProviderContractError(error)
  );
}

/**
 * Whether a failed response's usage is the provider's final count. A response that ended with a stop
 * the provider stated, or that drained before an adapter refused to map it, carries one. A stream cut
 * off carries only what it had reported so far.
 */
function hasFinalUsage(error: unknown): boolean {
  if (!isProviderContractError(error)) return false;
  const stop = own(error, 'stop');
  if (typeof stop === 'string') return stop !== 'no-terminal-signal' && stop !== 'provider-error';
  // The output-limit errors of the OpenAI and OpenRouter adapters name their finish reason instead.
  if (own(error, 'finishReason') === 'length') return true;
  return error.reason === 'unlisted-block' || error.reason === 'unadvertised-modality';
}

const DESCRIBED_MEMBERS = [
  'billing',
  'purpose',
  'senderClaim',
  'connection',
  'quota',
  'charge',
  'modeledRetailValue',
  'evidence',
] as const;

/** A call that has not ended has no charge yet, whatever the host answered. */
const AMOUNT_MEMBERS: ReadonlySet<string> = new Set(['charge', 'modeledRetailValue']);

type MaybePromise<Value> = Value | Promise<Value>;

function after<Value, Result>(
  value: MaybePromise<Value>,
  next: (value: Value) => MaybePromise<Result>,
): MaybePromise<Result> {
  // eslint-disable-next-line promise/no-callback-in-promise -- `next` is the continuation itself.
  return value instanceof Promise ? value.then(next) : next(value);
}

interface Call {
  readonly step: number;
  readonly provider: string;
  readonly model: string;
  /** The execution of the step this call belongs to, and the stream derived from it. */
  readonly identity: MaybePromise<{ execution: string; streamId: string } | undefined>;
  /** The successful observation, once the call has succeeded and the host has described it. */
  success?: MaybePromise<ModelEvent | undefined>;
}

/** What the model observer needs from the run observer. */
export interface ModelObserverContext {
  readonly run: Readonly<{ scope: string; id: string }>;
  readonly identity: object;
  /** Stands in for a saved execution in a run that saves nothing. */
  readonly incarnation: string;
  readonly runtime: RuntimeServices;
  readonly options: SemanticRevision2Options;
  readonly readStepExecution?: StepExecutionReader | undefined;
  readonly label: (value: unknown) => string;
  offer(event: SemanticEventV2): void;
  /** Counts an observation that could not be built. No reason leaves: it may hold private text. */
  reject(): void;
}

/** Observes one run's provider calls in revision 2. */
export function createModelObserver(emitter: object, context: ModelObserverContext) {
  const { run, runtime, options, readStepExecution, label } = context;
  // Read now: a caller may change its options while the run is under way.
  const { describeDispatch, deadlineMilliseconds: deadline = 5000 } = options;
  const ordinals = new Map<number, number>();
  /** The execution each step under way was named with, so a retry cannot take a later one. */
  const executions = new Map<number, Promise<string | undefined>>();
  const calls: Call[] = [];
  let selected = { step: 0, provider: label(undefined), model: label(undefined) };

  function reject(): undefined {
    context.reject();
    return undefined;
  }

  /** The host's answer, bounded in time. A throw, a rejection and a hang are one refusal. */
  function describe(dispatch: SemanticDispatch): MaybePromise<unknown> {
    try {
      const answer: unknown = Reflect.apply(describeDispatch, options, [dispatch]);
      if (typeof (answer as PromiseLike<unknown> | undefined)?.then !== 'function') return answer;
      return new Promise<unknown>((resolve) => {
        const timer = runtime.timers.setTimeout(() => resolve(undefined), deadline);
        const settle = (value: unknown): void => {
          runtime.timers.clearTimeout(timer);
          resolve(value);
        };
        void Promise.resolve(answer as PromiseLike<unknown>).then(settle, () => settle(undefined));
      });
    } catch {
      return undefined;
    }
  }

  function build(
    fields: Pick<ModelEvent, 'streamId' | 'sequence' | 'phase' | 'observation'>,
  ): ModelEvent | undefined {
    const result = SemanticEventV2Schema.safeParse({
      ...fields,
      version: 2,
      kind: 'model',
      observationId: 'model',
      eventId: `${fields.streamId}:${fields.sequence}`,
      observedAt: runtime.clock.nowISO(),
      identity: context.identity,
    });
    if (!result.success || result.data.kind !== 'model') return reject();
    context.offer(result.data);
    return result.data;
  }

  /** Asks the host about one phase of a call and exports what it makes of the answer. */
  function observe(
    call: Call,
    phase: SemanticDispatch['phase'],
    outcome: { readonly model: string; readonly counts?: Counts | undefined },
  ): MaybePromise<ModelEvent | undefined> {
    return after(call.identity, (identity) => {
      if (identity === undefined) return reject();
      const { streamId } = identity;
      const answer = describe(
        Object.freeze({
          run: Object.freeze({ ...run }),
          step: call.step,
          dispatch: Object.freeze({ streamId, observationId: 'model' }),
          phase,
          provider: call.provider,
          model: outcome.model,
        }),
      );
      return after(answer, (description) => {
        try {
          if (typeof description !== 'object' || description === null) return reject();
          const described: Record<string, unknown> = {};
          for (const member of DESCRIBED_MEMBERS) {
            if (phase === 'started' && AMOUNT_MEMBERS.has(member)) continue;
            const value = own(description, member);
            if (value !== undefined) described[member] = value;
          }
          return build({
            streamId,
            sequence: phase === 'started' ? 1 : 2,
            phase: 'provisional',
            // The schema is what validates the host's members.
            observation: {
              ...described,
              provider: call.provider,
              model: outcome.model,
              outcome: phase,
              usage: usageFrom(outcome.counts, own(description, 'usage')),
            } as ModelObservation,
          });
        } catch {
          return reject();
        }
      });
    });
  }

  function identify(step: number): Call['identity'] {
    const ordinal = (ordinals.get(step) ?? 0) + 1;
    ordinals.set(step, ordinal);
    const named = (execution: string | undefined) =>
      execution === undefined
        ? undefined
        : {
            execution,
            streamId: sha256HexSync(
              JSON.stringify(['model-dispatch', run.scope, run.id, execution, step, ordinal]),
            ),
          };
    if (readStepExecution === undefined) return named(context.incarnation);
    const execution = executions.get(step) ?? readStepExecution(step).catch(() => undefined);
    executions.set(step, execution);
    return execution.then(named);
  }

  observers.set(emitter, () => {
    const call: Call = { ...selected, identity: identify(selected.step) };
    calls.push(call);
    void observe(call, 'started', { model: call.model });
    return {
      succeeded(response) {
        // Copied now: a hook may change the response before the host has answered.
        const counts = countsOf(response);
        const model =
          call.model === 'unknown'
            ? label(own(own(response, 'metadata'), 'effectiveModel'))
            : call.model;
        call.success = observe(call, 'succeeded', { model, counts });
      },
      failed(error, canceled) {
        if (!isKnownFailure(error, canceled)) return;
        const counts = hasFinalUsage(error) ? countsOf(error) : undefined;
        void observe(call, 'failed', { model: call.model, counts });
      },
    };
  });

  /**
   * Restates, as committed, the last successful call of the execution that saved each step. A call
   * that was replaced, by a retry or by a later execution of its step, is not what was saved.
   */
  async function commit(savedSteps: readonly number[]): Promise<void> {
    if (readStepExecution === undefined) return;
    for (const step of savedSteps) {
      const made = calls.filter((call) => call.step === step && call.success !== undefined);
      if (made.length === 0) continue;
      const saved = await readStepExecution(step);
      for (const call of made.toReversed()) {
        const identity = await call.identity;
        if (identity?.execution !== saved) continue;
        const success = await call.success;
        if (success === undefined) break;
        build({
          streamId: success.streamId,
          sequence: 3,
          phase: 'committed',
          observation: success.observation,
        });
        break;
      }
    }
  }

  return {
    /** Records the step and the redacted provider and model the next calls are issued under. */
    select(step: number, provider: string, model: string): void {
      selected = { step, provider, model };
    },
    commit,
    /** A step that starts is a new execution of it, so its name is read again. */
    began(step: number): void {
      executions.delete(step);
    },
    stop(): void {
      observers.delete(emitter);
    },
  };
}
