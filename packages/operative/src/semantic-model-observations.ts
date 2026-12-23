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

import {
  extractStatusCode,
  isProviderContractError,
  isToolCallParseError,
  ProviderError,
} from './providers/errors';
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

/**
 * How a durable run names the executions of its steps. A name is `undefined` when the engine holds
 * no record to make it from.
 */
export interface StepExecutionReader {
  /** The execution under way in this engine. Call it while the step runs. */
  current(): Promise<string | undefined>;
  /** Each step's latest saved execution, all of them from one read. */
  saved(): Promise<(step: number) => string | undefined>;
}

/** The engine reads {@link stepExecutionReader} needs. */
export interface StepExecutionEngine {
  get(runId: string): Promise<{ workflowExecutionToken?: string | undefined } | null>;
  getCurrentCheckpointStep(runId: string): Promise<number | null>;
  getTimeline(
    runId: string,
  ): Promise<readonly { readonly step: number; readonly operationLabel: string }[]>;
}

/**
 * Names a durable step's execution: the run's execution token and the checkpoint the engine committed
 * before it ran the step's `step-<n>` memo. The token is read once. The execution under way comes from
 * the cursor this engine holds in memory, so another engine that takes the run over cannot rename it.
 */
export function stepExecutionReader(
  engine: StepExecutionEngine,
  runId: string,
): StepExecutionReader {
  let token: Promise<string> | undefined;
  const executionToken = (): Promise<string> =>
    (token ??= engine.get(runId).then(
      (state) => state?.workflowExecutionToken ?? '',
      (error: unknown) => {
        token = undefined;
        throw error;
      },
    ));
  const named = (execution: string, checkpoint: number) => JSON.stringify([execution, checkpoint]);
  return {
    async current() {
      // Asked first, and before any await: the cursor is the one this process holds now.
      const cursor = engine.getCurrentCheckpointStep(runId);
      const [checkpoint, execution] = await Promise.all([cursor, executionToken()]);
      return checkpoint === null ? undefined : named(execution, checkpoint);
    },
    async saved() {
      const [timeline, execution] = await Promise.all([
        engine.getTimeline(runId),
        executionToken(),
      ]);
      const latest = new Map(timeline.map((entry) => [entry.operationLabel, entry.step]));
      return (step) => {
        const checkpoint = latest.get(`step-${step}`);
        return checkpoint === undefined ? undefined : named(execution, checkpoint);
      };
    },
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
      // A canceled stream returns what had arrived: not an answer, and its counts are partial.
      if (context.signal?.aborted === true) call.failed(undefined, true);
      else call.succeeded(response);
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
  // A count the adapter says the provider never stated is a placeholder, not a number.
  const unstated = own(usage, 'unstated');
  const stated = (key: 'prompt' | 'completion') =>
    Array.isArray(unstated) && unstated.includes(key) ? undefined : own(usage, key);
  return {
    prompt: stated('prompt'),
    completion: stated('completion'),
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
 * What an `OpenAIConnectionError` says. It sets no `statusCode`, which would make it retryable, so
 * the endpoint's status is in its detail. Any `reason` but `provider-failure` is the host's
 * admission refusing the call before it ran, and every `failure` but `uncertain-completion` is an
 * answer or a request that was never sent.
 */
function isKnownConnectionFailure(error: unknown): boolean {
  const reason = own(error, 'reason');
  if (reason !== 'provider-failure') return true;
  const failure = own(error, 'failure');
  if (typeof failure === 'string' && failure !== 'uncertain-completion') return true;
  // A stop is the provider's verdict on a response it began; a status is its answer to the request.
  const detail = own(error, 'detail');
  return own(detail, 'stop') !== undefined || own(detail, 'statusCode') !== undefined;
}

/**
 * Whether a failed call is known to have failed. A canceled call, a verdict on a response, an
 * answer with a status or billed usage, and a call refused before any request are known. Anything
 * else, a lost connection or a timeout included, says only that nothing came back, so the call may
 * still have run.
 */
function isKnownFailure(error: unknown, canceled: boolean): boolean {
  if (canceled || isProviderContractError(error) || isToolCallParseError(error)) return true;
  if (!(error instanceof ProviderError)) return extractStatusCode(error) !== undefined;
  if (error.statusCode !== undefined || error.usage !== undefined) return true;
  const name = own(error, 'name');
  // A plan error is what the endpoint said, or no request at all. A host that builds one itself for
  // a call that may have been sent, as one does when the account signs out under it, reads `failed`.
  if (name === 'OpenAIPlanError') return true;
  if (name === 'OpenAIConnectionError') return isKnownConnectionFailure(error);
  // An adapter wraps the error it caught, so a lost connection has an `Error` for its cause. With
  // none, the adapter raised this itself or the provider answered with an error record.
  return !(error.cause instanceof Error);
}

/**
 * Whether a failed response's usage is the provider's final count, which takes a terminal stop the
 * adapter saw. A stream cut off carries only what it had reported so far.
 */
function hasFinalUsage(error: unknown): boolean {
  // Thrown only once the response has ended: see the class.
  if (isToolCallParseError(error)) return true;
  if (!isProviderContractError(error)) return false;
  const stop = own(error, 'stop');
  if (typeof stop === 'string') {
    if (stop === 'no-terminal-signal' || stop === 'provider-error') return false;
    // With no value of the provider's, the response stated no stop: a refusal is read from the
    // message, and a whole response can omit its reason.
    return own(error, 'rawStop') !== undefined;
  }
  // The output-limit errors of the OpenAI and OpenRouter adapters name their finish reason instead.
  if (own(error, 'finishReason') === 'length') return true;
  // An unmapped part is found as the response arrives, so the adapter says whether it ended.
  return (
    (error.reason === 'unlisted-block' || error.reason === 'unadvertised-modality') &&
    own(error, 'stopSeen') === true
  );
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
  /** Counts saved-step commits that could not be made. */
  unconfirmed(steps: number): void;
  /**
   * Takes every piece of work that may still offer an observation, as it starts. `holdProcess` keeps
   * the process open for its deadlines while someone waits on it.
   */
  pending(work: Promise<unknown>, holdProcess: (held: boolean) => void): void;
}

/** Lets a timer be scheduled that does not, by itself, keep the process open. */
interface Referenceable {
  ref?: () => void;
  unref?: () => void;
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
  /** The deadlines still pending, and whether anything is waiting on their answers. */
  const deadlines = new Set<Referenceable>();
  let awaited = false;

  /** A source that never answers must not keep the process open, unless a flush waits on it. */
  function holdTimer(timer: Referenceable): void {
    if (awaited) timer.ref?.();
    else timer.unref?.();
  }

  function holdProcess(held: boolean): void {
    awaited = held;
    for (const timer of deadlines) holdTimer(timer);
  }

  /** Reports work under way, so a `flush` waits for what it may still offer. */
  function track<Value>(work: MaybePromise<Value>): MaybePromise<Value> {
    if (work instanceof Promise) context.pending(work, holdProcess);
    return work;
  }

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
        const settle = (value: unknown): void => {
          runtime.timers.clearTimeout(timer);
          deadlines.delete(timer as Referenceable);
          resolve(value);
        };
        const timer = runtime.timers.setTimeout(() => settle(undefined), deadline);
        if (typeof timer === 'object' && timer !== null) {
          deadlines.add(timer);
          holdTimer(timer);
        }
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
    const observed = after(call.identity, (identity) => {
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
    return track(observed);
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
    return (executions.get(step) ?? name(step)).then(named);
  }

  function name(step: number): Promise<string | undefined> {
    const execution = readStepExecution!.current().catch(() => undefined);
    executions.set(step, execution);
    return execution;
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
        const counts = !canceled && hasFinalUsage(error) ? countsOf(error) : undefined;
        void observe(call, 'failed', { model: call.model, counts });
      },
    };
  });

  /**
   * Restates, as committed, the last successful call of the execution that saved each step. A call
   * that was replaced, by a retry or by a later execution of its step, is not what was saved.
   */
  async function commit(readSavedSteps: () => Promise<readonly number[]>): Promise<void> {
    if (readStepExecution === undefined) return;
    const succeeded = calls.filter((call) => call.success !== undefined);
    if (succeeded.length === 0) return;
    // Steps with a successful call that no saved record has yet confirmed.
    const unconfirmed = new Set(succeeded.map((call) => call.step));
    try {
      const [savedSteps, executionOf] = await Promise.all([
        readSavedSteps(),
        readStepExecution.saved(),
      ]);
      for (const step of savedSteps) {
        const saved = executionOf(step);
        for (const call of succeeded.filter((made) => made.step === step).toReversed()) {
          const identity = await call.identity;
          if (saved === undefined || identity?.execution !== saved) continue;
          unconfirmed.delete(step);
          const success = await call.success;
          if (success !== undefined) {
            build({
              streamId: success.streamId,
              sequence: 3,
              phase: 'committed',
              observation: success.observation,
            });
          }
          // An earlier call of the same execution was replaced, committed or not.
          break;
        }
      }
    } finally {
      if (unconfirmed.size > 0) context.unconfirmed(unconfirmed.size);
    }
  }

  return {
    /** Records the step and the redacted provider and model the next calls are issued under. */
    select(step: number, provider: string, model: string): void {
      selected = { step, provider, model };
    },
    /** Commits the saved steps' calls. Settles when done; a `flush` waits for it either way. */
    commit: (readSavedSteps: () => Promise<readonly number[]>): Promise<void> => {
      const committing = commit(readSavedSteps);
      context.pending(committing, holdProcess);
      return committing;
    },
    /** A step that starts is a new execution of it, so its name is read again. */
    began(step: number): void {
      if (readStepExecution !== undefined) void name(step);
    },
    stop(): void {
      observers.delete(emitter);
    },
  };
}
