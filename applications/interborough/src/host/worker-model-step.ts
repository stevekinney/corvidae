/**
 * One model step of an agent, made on its paired Worker and paid for at most once (COR-3669).
 *
 * The step is a workflow of its own on Bureau's engine, `model`, with one Activity that only the
 * Worker's own queue is offered. Its ID names the run and the step, so whoever asks for the step
 * again, after a retry or a restart, finds that workflow and its answer and never starts another.
 * The rule above every other: when it isn't known whether a request was sent, it is never sent
 * again. Nothing here falls back to a model connection of this host.
 *
 * - {@link createWorkerModelSteps} makes the workflow, its interceptor and the agents' `generate`.
 *   They exist before the Bureau, whose recovery may ask for a step while the host still starts. So
 *   a step waits for {@link WorkerModelSteps.attach}, which gives it the engine and the pairings.
 * - Nothing of a step is stored while it waits for its Worker. It looks again when told that
 *   something {@link WorkerModelSteps.changed}. A step whose Worker is away for the whole
 *   {@link LIMIT} ends, unless a Worker has its task by then, and nothing of it is sent later.
 * - A host that stops cancels nothing. Its next start finds the same workflow, and takes the request
 *   that was sent for the step's request, whatever the run's memory says by then.
 * - **A `model` workflow lasts as long as its run goes on.** One function, `wanted`, holds that rule.
 *   It is asked by the host that runs the workflow, at each change, and in the very write that gives
 *   the task to a Worker, at whichever host the Worker is.
 *
 * @module worker-model-step
 */

import { canonicalJson } from '@lostgradient/backchannel/internals';
import {
  MODEL_WORKFLOW_TYPE,
  modelWorkflowId,
  modelWorkflowTag,
  type RunWorker,
  type RunWorkerEnding,
} from '@lostgradient/bureau';
import { hmacSha256HexSync, sha256HexSync, timingSafeEqualText } from '@lostgradient/cryptography';
import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  RuntimeServices,
} from '@lostgradient/operative';
import { unstatedCounts } from '@lostgradient/operative/provider-kit';
import type { ConditionalBatchCondition, Storage } from '@lostgradient/storage';
import {
  activity,
  decode,
  DEFAULT_RETRY_POLICY,
  KEYS,
  taskLedgerKey,
  workflow,
  WorkflowAlreadyExistsError,
  type Interceptor,
  type RegistryAgnosticEngine,
  type TaskCommitGuard,
  type WeftServer,
  type WorkflowState,
} from '@lostgradient/weft';
import {
  WEFT_CLAIM_HEADER,
  WEFT_WORKER_FAILURE_MESSAGES,
  WEFT_WORKER_FAILURES,
} from '@lostgradient/worker-host/weft';
import { isStreamingMessage, type Message } from 'conversationalist';
import { z } from 'zod';

import { personalQueue } from '~/src/lib/personal-queue.ts';
import type { Standing } from './worker-enrollment.ts';
import type { WorkerStandingNow } from './worker-presence.ts';
import { failureText, type WorkerFailureCode, type WorkerWait } from './worker-words.ts';

/** A step that ended without an answer. Its message is safe for everyone who may read the run. */
class WorkerModelStepError extends Error {
  constructor(readonly code: WorkerFailureCode) {
    super(failureText(code));
    this.name = 'WorkerModelStepError';
  }
}

/**
 * How long a step waits for a Worker that is away: this many turns of a timer, so it is time this
 * host runs. A turn that ends late, because the computer slept, is one turn all the same.
 */
const LIMIT = { turns: 60, turnMilliseconds: 10_000 } as const;
/** The cancel's reason for a task no Worker took, which the workflow stores as its code. */
const EXPIRED = 'worker-wait-expired';

/**
 * The failures of the Activity that prove no request was made. A message that isn't here, one nobody
 * knows included, leaves that open. Each is listed by hand, so a new one is never taken for proof.
 */
const NOTHING_SENT: ReadonlySet<string> = new Set([
  'invalid_claim',
  'invalid_input',
  'admission_failed',
  'unsafe_request',
  'unknown_feature',
  'runtime_unsupported',
  'capability_unavailable',
  'no_candidates',
  'grant_revoked',
  'grant_principal_mismatch',
  'grant_scope_mismatch',
  'grant_activity_missing',
  'grant_capability_missing',
  'grant_connection_missing',
  'grant_billing_missing',
  'connection_unknown',
  'connection_revoked',
  'connection_revision_changed',
  'connection_offline',
  'connection_exhausted',
  'connection_not_verified',
  'scope_changed',
  'installation_changed',
  'generation_changed',
  'registration_missing',
  'local_permission_disabled',
  'activity_not_accepted',
]);

const text = z.string().min(1);
const count = z.int().min(0);
const billing = z.enum(['api-key', 'plan', 'platform', 'none']);

const taskShape = z.strictObject({
  model: text,
  tools: z.array(z.never()),
  input: z.strictObject({
    messages: z
      .array(z.strictObject({ role: z.enum(['system', 'user', 'assistant']), content: z.string() }))
      .min(1),
  }),
});

/** The stored input of a `model` workflow. The claim and the task are sent as they are here. */
const modelInput = z.strictObject({
  version: z.literal(1),
  run: text,
  step: count,
  queue: text,
  claim: z.strictObject({
    version: z.literal(1),
    principal: text,
    scope: text,
    installationId: text,
    expectedGeneration: count,
    connection: z.strictObject({
      reference: z.strictObject({ scope: text, id: text }),
      revision: count,
    }),
    billingIntent: billing,
  }),
  task: taskShape,
  digest: z.string().regex(/^[\da-f]{64}$/),
});
type ModelInput = z.infer<typeof modelInput>;
type ModelTask = z.infer<typeof taskShape>;

/** What the Activity returns. A count the provider didn't state is absent. */
const workerAnswer = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('completed'),
    dispatched: z.literal(true),
    output: z.object({
      text: z.string(),
      usage: z.object({
        inputTokens: count.optional(),
        outputTokens: count.optional(),
        cachedInputTokens: count.optional(),
      }),
    }),
  }),
  z.object({ status: z.enum(['denied', 'disconnected']), dispatched: z.literal(false) }),
  z.object({ status: z.literal('reauthentication'), dispatched: z.boolean() }),
  z.object({ status: z.literal('quota'), dispatched: z.literal(true) }),
]);

/** What a `model` workflow stores as its result, for an answer and for a failure. */
const storedOutcome = z.discriminatedUnion('status', [
  z.object({ version: z.literal(1), status: z.literal('answered'), answer: z.unknown() }),
  z.object({
    version: z.literal(1),
    status: z.literal('failed'),
    code: z.enum(['worker-refused', 'worker-not-paired', 'worker-wait-expired', 'ambiguous']),
  }),
]);
type StoredOutcome = z.infer<typeof storedOutcome>;

/** The Worker, connection, payer and model an agent's step is sent to. */
export type WorkerModelChoice = {
  /** The paired Worker. */
  readonly installationId: string;
  /** The Worker's own name for one of its connections. */
  readonly connection: string;
  /** Who that connection must bill. */
  readonly billing: z.infer<typeof billing>;
  /** The model the step asks for, which the Worker must offer on that connection. */
  readonly model: string;
};

/** The pairing of one installation, as storage has it now. */
export type StandingPairing = {
  /** The person who paired it, as a run's owner is written. */
  readonly owner: string;
  /** Which pairing of that installation this is. A step begun under an earlier one is refused. */
  readonly generation: number;
  /** The random identifier of that person, which the Worker's own approval names. */
  readonly principal: string;
  /** The storage's one scope, which the Worker's connections are named in. */
  readonly scopeId: string;
  /** Whether that person is an administrator still. */
  readonly standing: () => Promise<Standing>;
};

/** What a Worker last said it may call. */
export type WorkerOffer = {
  /** The Worker's own name for the connection. */
  readonly id: string;
  /** The connection's revision, which the step's claim names. */
  readonly revision: number;
  /** Who the connection bills. */
  readonly billing: string;
  /** The models it may call. */
  readonly models: readonly string[];
};

/** What a step needs of the host, all of it only once the host has started. */
export type WorkerModelStepHost = {
  /** The engine that runs each step as a workflow. */
  readonly engine: RegistryAgnosticEngine;
  /** Where the engine keeps its workflows and tasks. */
  readonly storage: Pick<Storage, 'get' | 'scan'>;
  /** Signs the steps this host starts. Hosts on one storage share it, and no caller has it. */
  readonly signingKey: string;
  /** Cancels a step's task, such as one still queued or one whose Worker is no longer paired. */
  readonly cancelTask: WeftServer['cancelTask'];
  /** Ends a step's task only while no Worker has it, for a step that waited too long. */
  readonly cancelQueuedTask: WeftServer['cancelQueuedTask'];
  /** Counts how long a Worker has been away. */
  readonly timers: Pick<RuntimeServices['timers'], 'setTimeout' | 'clearTimeout'>;
  /** Whether the Worker is there now, and which absence this is if it isn't. */
  readonly standingOf: (installationId: string) => Promise<WorkerStandingNow>;
  /** Whether an API key set the run off, whoever the key belongs to. */
  readonly startedByKey: (runId: string) => Promise<boolean>;
  /** Tells whoever shows a run that what it waits for its Worker for changed, and nothing else. */
  readonly waitChanged: (runId: string) => void;
  /** Writes which Worker a run uses with the run, and why it failed there, if it did. */
  readonly recordWorker: (runId: string, worker: RunWorker | RunWorkerEnding) => Promise<void>;
  /** The `active` pairing, or `undefined` for none. Rejects when the row can't be read. */
  readonly pairingOf: (installationId: string) => Promise<StandingPairing | undefined>;
  /** What the Worker offers while it is connected at any host and taking work. */
  readonly offersOf: (installationId: string) => Promise<readonly WorkerOffer[] | undefined>;
  /** The person whose run it is, or `undefined` when none is known. */
  readonly ownerOf: (runId: string) => Promise<string | undefined>;
  /** Whether the chat the run is in was deleted. A run at another host goes on all the same. */
  readonly chatIsGone: (runId: string) => Promise<boolean>;
  /** Everyone whose work is in the run, its owner included, or `undefined` when that isn't known. */
  readonly peopleOf: (runId: string) => Promise<readonly string[] | undefined>;
};

const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'timed-out']);
/** The states of a task with no answer accepted yet. In any other, how the step ends is decided. */
const HELD: ReadonlySet<string> = new Set(['queued', 'leased']);

/** What has to be the same when a step is asked for again. */
function digestOf(input: Pick<ModelInput, 'queue' | 'claim' | 'task'>): string {
  const { queue, claim, task } = input;
  const { billingIntent, connection } = claim;
  const { reference } = connection;
  return sha256HexSync(canonicalJson({ queue, reference, billingIntent, task }));
}

const SIGNED = /^model-run:started-([\da-f-]{36})-([\da-f]{64})$/;

/**
 * The tag that proves a dispatcher started this workflow, and which one. It signs the workflow's ID
 * and its whole input with a key that never leaves the hosts, so a caller who starts a workflow, or
 * copies the tags of another, can make none for a request the dispatcher didn't make.
 */
function signed(key: string, dispatcher: string, id: string, input: ModelInput): string {
  const signature = hmacSha256HexSync(key, canonicalJson({ dispatcher, id, input }));
  return `model-run:started-${dispatcher}-${signature}`;
}

type StoredStep = {
  readonly id: string;
  readonly input?: unknown;
  readonly tags?: readonly string[] | undefined;
};

/** The input of a `model` workflow whose ID is that of the step it names, or `undefined`. */
function namedStep(state: StoredStep): ModelInput | undefined {
  const { success, data } = modelInput.safeParse(state.input);
  return success && state.id === modelWorkflowId(data.run, data.step) ? data : undefined;
}

/** The input of a `model` workflow and the dispatcher that started it, or `undefined` without proof. */
function provenStep(
  key: string,
  state: StoredStep,
): { readonly dispatcher: string; readonly input: ModelInput } | undefined {
  const input = namedStep(state);
  if (input === undefined) return undefined;
  for (const tag of state.tags ?? []) {
    const [, dispatcher] = SIGNED.exec(tag) ?? [];
    if (dispatcher === undefined) continue;
    if (timingSafeEqualText(tag, signed(key, dispatcher, state.id, input)))
      return { dispatcher, input };
  }
  return undefined;
}

/** The words of one row, `undefined` for a row that is not sent, or `'other'` for more than words. */
function wordsOf(message: Message): 'other' | { readonly words: string } | undefined {
  if (message.hidden || isStreamingMessage(message) || message.role === 'snapshot')
    return undefined;
  if (message.role === 'tool-call' || message.role === 'tool-result') return 'other';
  if (typeof message.content === 'string') return { words: message.content };
  const words: string[] = [];
  for (const part of message.content) {
    if (part.type === 'text') words.push(part.text);
    else if (part.type !== 'thinking' && part.type !== 'redacted_thinking') return 'other';
  }
  return { words: words.join('') };
}

/** The step as the Worker is asked it, or `undefined` when it holds more than text. */
function taskOf(context: GenerateContext, model: string): ModelTask | undefined {
  if (context.toolbox.tools().length > 0 || context.responseFormat !== undefined) return undefined;
  const { ids, messages: rows } = context.conversation.current;
  const messages: ModelTask['input']['messages'] = [];
  for (const id of ids) {
    const row = rows[id];
    const found = row === undefined ? undefined : wordsOf(row);
    if (row === undefined || found === undefined) continue;
    if (found === 'other') return undefined;
    // As a provider's own adapter does: an empty row says nothing, and a provider may refuse one.
    if (found.words === '') continue;
    const role = row.role === 'user' || row.role === 'assistant' ? row.role : 'system';
    messages.push({ role, content: found.words });
  }
  return messages.length === 0 ? undefined : { model, tools: [], input: { messages } };
}

/** The response of a completed answer, or the error every other outcome is. */
function responseOf(state: WorkflowState | null, payer: ModelInput['claim']['billingIntent']) {
  const outcome = storedOutcome.safeParse(state?.status === 'completed' ? state.result : undefined);
  if (!outcome.success) throw new WorkerModelStepError('ambiguous');
  if (outcome.data.status === 'failed') throw new WorkerModelStepError(outcome.data.code);
  const answer = workerAnswer.safeParse(outcome.data.answer);
  if (!answer.success) throw new WorkerModelStepError('ambiguous');
  switch (answer.data.status) {
    case 'denied':
    case 'disconnected':
      throw new WorkerModelStepError('worker-refused');
    case 'reauthentication':
      throw new WorkerModelStepError(
        answer.data.dispatched ? 'worker-credential-rejected' : 'worker-sign-in',
      );
    case 'quota':
      throw new WorkerModelStepError('worker-quota');
    case 'completed': {
      const { text: content, usage } = answer.data.output;
      const { inputTokens = 0, outputTokens = 0, cachedInputTokens } = usage;
      return {
        content,
        toolCalls: [],
        usage: {
          // The stated input count includes the cached one, which is kept apart here.
          prompt: Math.max(inputTokens - (cachedInputTokens ?? 0), 0),
          completion: outputTokens,
          total: inputTokens + outputTokens,
          ...unstatedCounts(usage.inputTokens, usage.outputTokens),
          ...(cachedInputTokens === undefined ? {} : { cacheReadTokens: cachedInputTokens }),
          billing: payer,
          runtime: 'customer-managed',
        },
      } satisfies GenerateResponse;
    }
  }
}

const failed = (code: Extract<StoredOutcome, { status: 'failed' }>['code']): StoredOutcome => ({
  version: 1,
  status: 'failed',
  code,
});

/** The code of an Activity that failed, from its message alone. */
function codeOfFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (NOTHING_SENT.has(message)) return 'worker-refused';
  return message === 'worker-not-paired' || message === EXPIRED ? message : 'ambiguous';
}

/**
 * The workflow and its interceptor. The interceptor is shown an Activity's input and its workflow's
 * ID, and not the workflow's input, so the body leaves that under the ID before it asks for the
 * Activity. A recovered workflow runs its body again, and leaves it again.
 */
function createModelWorkflow(asked: (workflowId: string) => void) {
  const inputs = new Map<string, ModelInput>();
  const generate = activity({
    name: 'generate',
    execute: async (_task: ModelTask): Promise<unknown> => {
      throw new Error('A model step on a Worker never runs on this host.');
    },
  });

  const definition = workflow({ name: MODEL_WORKFLOW_TYPE })
    .activities({ generate })
    .execute(async function* (context, given: unknown) {
      const parsed = modelInput.safeParse(given);
      if (!parsed.success) return failed('worker-refused');
      const input = parsed.data;
      inputs.set(context.workflowId, input);
      try {
        const answer = yield* context.run(generate, input.task, {
          queue: input.queue,
          retry: { ...DEFAULT_RETRY_POLICY, nonRetryableErrors: [...WEFT_WORKER_FAILURE_MESSAGES] },
        });
        return { version: 1, status: 'answered', answer } satisfies StoredOutcome;
      } catch (error) {
        return failed(codeOfFailure(error));
      } finally {
        inputs.delete(context.workflowId);
      }
    });

  const interceptor: Interceptor = {
    *activity(interception, next) {
      const input = inputs.get(interception.workflowId);
      // Only a `model` workflow leaves an input here.
      if (input === undefined) return yield* next(interception);
      // A fork, or a start under an ID of its own, would pay again for a step already paid for.
      if (interception.workflowId !== modelWorkflowId(input.run, input.step))
        throw new Error(WEFT_WORKER_FAILURES.invalidClaim);
      interception.headers.set(WEFT_CLAIM_HEADER, JSON.stringify(input.claim));
      asked(interception.workflowId);
      return yield* next(interception);
    },
  };
  return { definition, interceptor };
}

/** The current task of a `model` workflow: whether any Worker ever took the step, and its state. */
type StepTask = {
  readonly operationId: string;
  readonly state: string;
  readonly taken: boolean;
  /** Whether it is the step's only task, and was canceled before any Worker had it. */
  readonly canceledUntaken: boolean;
};

const ledgerRow = z.object({
  workflowId: z.string(),
  operationId: z.string(),
  state: z.string(),
  startedAt: z.unknown().optional(),
  disposition: z.unknown().optional(),
  attempt: z.unknown().optional(),
  attemptToken: z.unknown().optional(),
});

/** The latest task of `workflowId`, or `undefined` before it has one. Rejects for one it can't read. */
async function currentTask(
  storage: Pick<Storage, 'scan'>,
  workflowId: string,
): Promise<StepTask | undefined> {
  let latest: { readonly attempt: number; readonly task: StepTask } | undefined;
  for await (const [, bytes] of storage.scan(taskLedgerKey(`async-act:v1:${workflowId}:`))) {
    const row = ledgerRow.parse(decode(bytes));
    if (row.workflowId !== workflowId) continue;
    const attempt = Number(row.operationId.slice(row.operationId.lastIndexOf(':') + 1));
    if (latest !== undefined && latest.attempt > attempt) continue;
    // Weft keeps `startedAt` when it queues a task again. A retry's task starts without one, and so
    // does a dead letter that an operator queues again, whose attempts go on from the last one.
    const taken = attempt !== 1 || row.startedAt !== undefined || Number(row.attempt) > 1;
    // Weft names no attempt in the record of a task that it canceled in the queue.
    const canceledUntaken =
      attempt === 1 &&
      row.attempt === 1 &&
      row.disposition === 'cancelled' &&
      row.attemptToken === undefined;
    latest = {
      attempt,
      task: { operationId: row.operationId, state: row.state, taken, canceledUntaken },
    };
  }
  return latest?.task;
}

const workflowRow = z.object({
  id: z.string(),
  status: z.string(),
  input: z.unknown(),
  tags: z.array(z.string()).optional(),
});

/** A stored workflow, whether it is over, and the condition that nothing has changed it. */
async function storedWorkflow(storage: Pick<Storage, 'get'>, workflowId: string) {
  const key = KEYS.workflow(workflowId);
  const bytes = await storage.get(key);
  if (bytes === null) return undefined;
  const state = workflowRow.parse(decode(bytes));
  const unchanged: ConditionalBatchCondition = { key, expectedValue: bytes };
  return { ...state, over: TERMINAL.has(state.status), unchanged };
}

/** A step that an agent asks for here, from its first look until it is answered or has failed. */
type AskedStep = {
  readonly workflowId: string;
  /** The Worker it is for: the one its request names, once there is a request. */
  installationId: string;
  /** Whether its workflow was asked for. Before, nothing of it exists and nothing was sent. */
  started: boolean;
  /** Whether it waited too long before that, so that its workflow is never asked for. */
  expired: boolean;
};

/** The model steps one host sends to its paired Workers. */
export function createWorkerModelSteps() {
  const ready = Promise.withResolvers<WorkerModelStepHost>();
  /** The workflow starts being made here, by ID, each with the error it ended in, if any. */
  const starts = new Map<string, Promise<unknown>>();
  /** Tells the steps this host started from those a restart or another host left it. */
  const dispatcher = crypto.randomUUID();
  /** The step each run asks for now, by the run's ID. */
  const askedSteps = new Map<string, AskedStep>();
  /**
   * The steps that gave up before they had a workflow, by the run's ID, until that run is over. An
   * agent that tries its model call again is told the same, and doesn't wait once more.
   */
  const gaveUp = new Map<string, string>();
  const halted = new AbortController();
  let turn = Promise.withResolvers<void>();
  let stopping = false;

  /**
   * The rule: a `model` workflow lasts as long as the run it names goes on. Answers what must still
   * hold in a write that acts for the step, and `undefined` once nobody waits for it. Then it is
   * canceled, its task is offered to nobody, and it is removed when its run is gone. Whether a
   * dispatcher sent it matters only to whoever takes its answer over ({@link same}).
   */
  async function wanted(
    host: WorkerModelStepHost,
    workflowId: string,
  ): Promise<readonly ConditionalBatchCondition[] | undefined> {
    const { engine, storage } = host;
    const step = await storedWorkflow(storage, workflowId);
    if (step === undefined) return undefined;
    const named = namedStep(step);
    if (named === undefined) return [];
    const run = await storedWorkflow(storage, named.run);
    // Started by hand on a one-person install, for a run that never was. A dispatcher's tag says that
    // there was one, also when the secret it was signed with has changed since.
    if (run === undefined && step.tags?.some((tag) => SIGNED.test(tag)) !== true) return [];
    const gone = run === undefined || (await host.chatIsGone(named.run));
    if (!step.over && !gone && !run.over) return [step.unchanged, run.unchanged];
    if (!step.over) await engine.cancel(workflowId);
    // The engine's cancel reaches only the tasks this host knows of.
    const task = await currentTask(storage, workflowId);
    if (task?.state === 'queued') await host.cancelTask(task.operationId);
    if (!gone || (await engine.purgeById(workflowId))) return undefined;
    if ((await storage.get(KEYS.workflow(workflowId))) !== null)
      throw new Error('A model step of a deleted run is still stored.');
    return undefined;
  }

  /** Holds the rule for a workflow this host runs, at each change, until the workflow is over. */
  async function follow(workflowId: string): Promise<void> {
    const host = await ready.promise;
    for (;;) {
      if (stopping) return;
      const change = turn.promise;
      // What can't be read or ended now is looked at again.
      const goesOn = await wanted(host, workflowId).catch(() => []);
      if (goesOn === undefined) return;
      await change;
    }
  }

  /** Rejects with the run's own reason once it is canceled, and never settles otherwise. */
  function cancellation(signal: AbortSignal | undefined): Promise<never> {
    const { promise, reject } = Promise.withResolvers<never>();
    const abort = () => reject(signal?.reason);
    if (signal?.aborted === true) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    // Raced, and left behind by whoever won.
    promise.catch(() => {});
    return promise;
  }

  /**
   * Counts how long a Worker has been away, until `over`, and calls `giveUp` once that is the limit.
   * It counts again from nothing whenever the Worker was there, and asks `giveUp` again at each turn
   * while the Worker stays away. A Worker whose standing can't be read is neither there nor away.
   */
  async function countAbsence(
    { standingOf, timers }: WorkerModelStepHost,
    installationId: string,
    over: AbortSignal,
    giveUp: () => Promise<void>,
  ): Promise<void> {
    const ended = Promise.withResolvers<void>();
    over.addEventListener('abort', () => ended.resolve(), { once: true });
    /** The absence that is counted. */
    let counted: string | undefined;
    let left: number = LIMIT.turns;
    let timer: { readonly done: Promise<'turn'>; readonly stop: () => void } | undefined;
    const startTurn = () => {
      const { promise, resolve } = Promise.withResolvers<'turn'>();
      // Counts the time this host runs while the Worker is away, which no event tells.
      // poll-reason: timer
      const handle = timers.setTimeout(() => resolve('turn'), LIMIT.turnMilliseconds);
      return { done: promise, stop: () => timers.clearTimeout(handle) };
    };
    const stopTurn = () => {
      timer?.stop();
      timer = undefined;
    };
    while (!over.aborted) {
      const change = turn.promise;
      const now = await standingOf(installationId).catch(() => undefined);
      if (over.aborted) break;
      if (now?.state === 'connected') {
        counted = undefined;
        stopTurn();
      } else if (now !== undefined && now.absence !== counted) {
        counted = now.absence;
        left = LIMIT.turns;
        stopTurn();
      } else if (now !== undefined && left === 0) {
        // What can't be read or ended now is tried again at the next turn.
        await giveUp().catch(() => {});
      }
      if (over.aborted) break;
      if (counted !== undefined) timer ??= startTurn();
      const woke = await Promise.race([
        change,
        ended.promise,
        ...(timer === undefined ? [] : [timer.done]),
      ]);
      if (woke === 'turn') {
        timer = undefined;
        left = Math.max(left - 1, 0);
      }
    }
    stopTurn();
  }

  /**
   * Ends the workflow of a step whose Worker was away for the whole limit, unless a Worker has its
   * task. Weft decides that in the write that ends the task, so nothing of it can be sent later. The
   * step learns what it came to from what its workflow stored, and never from here.
   */
  async function giveUpOn(host: WorkerModelStepHost, workflowId: string): Promise<void> {
    const task = await currentTask(host.storage, workflowId);
    const cancel = async (onlyIf: 'never-taken' | 'not-held') =>
      task === undefined
        ? 'not-found'
        : host.cancelQueuedTask(task.operationId, {
            onlyIf,
            reason: onlyIf === 'never-taken' ? EXPIRED : 'ambiguous',
          });
    let answer = await cancel(task?.taken === false ? 'never-taken' : 'not-held');
    if (answer === 'taken-before') answer = await cancel('not-held');
    // No write can say that nobody has a task that isn't there.
    if (answer === 'not-found') await host.engine.cancel(workflowId);
  }

  /** The input of a step nothing was started for, once its Worker is there and every check passed. */
  async function permitted(
    host: WorkerModelStepHost,
    choice: WorkerModelChoice,
    run: { readonly id: string; readonly step: number; readonly task: ModelTask | undefined },
    canceled: Promise<never>,
    waits: () => void,
  ): Promise<ModelInput> {
    const { installationId } = choice;
    let begun: number | undefined;
    for (;;) {
      // Taken before anything is read, so a change during a read is not missed.
      const change = turn.promise;
      const found = await Promise.race([look(), canceled]);
      if (found !== undefined) return found;
      waits();
      await Promise.race([change, canceled]);
    }

    async function look(): Promise<ModelInput | undefined> {
      if (stopping) return undefined;
      let pairing: StandingPairing | undefined;
      let offers: readonly WorkerOffer[] | undefined;
      let owner: string | undefined;
      try {
        // Over at another host, whose signal never reaches this one: nothing may start now.
        const own = await storedWorkflow(host.storage, run.id);
        // Without a workflow of its own, nothing could say when the run is over.
        if (own === undefined) throw new WorkerModelStepError('worker-not-only-yours');
        if (own.over) return undefined;
        owner = await host.ownerOf(run.id);
        pairing = await host.pairingOf(installationId);
        offers = pairing && (await host.offersOf(installationId));
      } catch (error) {
        if (error instanceof WorkerModelStepError) throw error;
        // Neither a yes nor a removal.
        return undefined;
      }
      if (pairing === undefined || owner !== pairing.owner)
        throw new WorkerModelStepError('worker-not-paired');
      begun ??= pairing.generation;
      if (pairing.generation !== begun) throw new WorkerModelStepError('worker-paired-again');
      if (offers === undefined) return undefined;
      const input = await checked(pairing, offers);
      // The checks took time, and a pairing that ended during them is not one to start under.
      const now = await host.pairingOf(installationId).catch(() => undefined);
      return now?.generation === pairing.generation ? input : undefined;
    }

    async function checked(
      pairing: StandingPairing,
      offers: readonly WorkerOffer[],
    ): Promise<ModelInput> {
      if ((await pairing.standing()) !== 'administrator')
        throw new WorkerModelStepError('worker-owner-unconfirmed');
      const people = await host.peopleOf(run.id).catch(() => undefined);
      if (people === undefined || people.some((person) => person !== pairing.owner))
        throw new WorkerModelStepError('worker-not-only-yours');
      const offer = offers.find(({ id }) => id === choice.connection);
      if (offer?.billing !== choice.billing || !offer.models.includes(choice.model))
        throw new WorkerModelStepError('worker-choice-not-offered');
      if (run.task === undefined) throw new WorkerModelStepError('worker-text-only');
      const unsigned = {
        version: 1 as const,
        run: run.id,
        step: run.step,
        queue: personalQueue(installationId),
        claim: {
          version: 1 as const,
          principal: pairing.principal,
          scope: pairing.scopeId,
          installationId,
          expectedGeneration: pairing.generation,
          connection: {
            reference: { scope: pairing.scopeId, id: offer.id },
            revision: offer.revision,
          },
          billingIntent: choice.billing,
        },
        task: run.task,
      };
      return { ...unsigned, digest: digestOf(unsigned) };
    }
  }

  /**
   * The step that was sent already. The request that was sent is the step's request: after a restart
   * the run's memory may say something else, and the answer is paid for all the same. One this
   * dispatcher sent has to be the one asked for now, and one that no dispatcher sent is not the step.
   */
  function same(
    host: WorkerModelStepHost,
    state: WorkflowState,
    choice: WorkerModelChoice,
    task: ModelTask | undefined,
  ): ModelInput {
    const proven = provenStep(host.signingKey, state);
    if (proven !== undefined && proven.dispatcher !== dispatcher) return proven.input;
    if (proven === undefined || task === undefined)
      throw new WorkerModelStepError('worker-content-changed');
    const { claim, digest } = proven.input;
    const asked = digestOf({
      queue: personalQueue(choice.installationId),
      claim: {
        ...claim,
        connection: {
          ...claim.connection,
          reference: { scope: claim.scope, id: choice.connection },
        },
        billingIntent: choice.billing,
      },
      task,
    });
    if (asked !== digest) throw new WorkerModelStepError('worker-content-changed');
    return proven.input;
  }

  /** The Worker that a stored step was sent to, by its signed input, or `undefined` without proof. */
  function workerOf(host: WorkerModelStepHost, state: WorkflowState | null): RunWorker | undefined {
    const claim = state === null ? undefined : provenStep(host.signingKey, state)?.input.claim;
    return (
      claim && {
        installationId: claim.installationId,
        connection: claim.connection.reference.id,
        billing: claim.billingIntent,
      }
    );
  }

  /**
   * Ends the workflow of a step that fails, before its run hears of it. Nothing stored says that a
   * step has failed, so this can't wait for the rule. When it can't be ended now, the rule ends it
   * with the run. So does a step that a hook in code aborts (`abortStep`): its signal says the same
   * when this host only loses the run to another, which still wants the answer.
   */
  async function endWithStep(host: WorkerModelStepHost, workflowId: string): Promise<void> {
    try {
      const step = await storedWorkflow(host.storage, workflowId);
      if (step === undefined || step.over || namedStep(step) === undefined) return;
      await host.engine.cancel(workflowId);
      await wanted(host, workflowId);
    } catch {
      // See above.
    }
  }

  /**
   * Ends a step that can no longer be answered. A pairing other than the claim's is removed access:
   * no session of the old one can take the task any more, and the Worker refuses the claim to one of
   * a new pairing. So a step no Worker had taken was never sent, and any other may have been.
   */
  async function supervise(host: WorkerModelStepHost, input: ModelInput): Promise<void> {
    const { engine } = host;
    const workflowId = modelWorkflowId(input.run, input.step);
    // Before the task: once the pairing has changed, whether the old one took it can't change.
    const pairing = await host.pairingOf(input.claim.installationId);
    if (pairing?.generation === input.claim.expectedGeneration) return;
    const task = await currentTask(host.storage, workflowId).catch(() => 'unreadable' as const);
    // Not queued yet. The engine says when it is, which is a change.
    if (task === undefined) return;
    if (task === 'unreadable' || (task.taken && HELD.has(task.state))) {
      await engine.cancel(workflowId);
    } else if (!task.taken && task.state === 'queued') {
      await host.cancelTask(task.operationId, 'worker-not-paired');
    }
  }

  /** Waits for the workflow to end, ending it itself when the Worker's access has. */
  async function outcomeOf(
    host: WorkerModelStepHost,
    input: ModelInput,
    canceled: Promise<never>,
  ): Promise<WorkflowState | null> {
    const { engine } = host;
    const workflowId = modelWorkflowId(input.run, input.step);
    /** The workflow once it has ended or is gone, `undefined` while it runs or can't be read. */
    async function ended(): Promise<WorkflowState | null | undefined> {
      try {
        const state = await engine.get(workflowId);
        return state === null || TERMINAL.has(state.status) ? state : undefined;
      } catch {
        return undefined;
      }
    }
    for (;;) {
      const change = turn.promise;
      // A rejection says only that this engine can't tell, or that it ended without a result.
      const settled = engine
        .getHandle(workflowId)
        .result()
        .catch(() => {});
      // What is stored decides, and not what the handle says.
      const before = await ended();
      if (before !== undefined) return before;
      const looked = supervise(host, input).catch(() => {});
      await Promise.race([Promise.all([looked, Promise.race([settled, change])]), canceled]);
      const after = await ended();
      if (after !== undefined) return after;
      await Promise.race([change, canceled]);
    }
  }

  /** What an ended workflow came to, in which only its own task can prove that nothing was sent. */
  async function responseTo(
    host: WorkerModelStepHost,
    workflowId: string,
    state: WorkflowState | null,
    payer: ModelInput['claim']['billingIntent'],
  ): Promise<GenerateResponse> {
    try {
      return responseOf(state, payer);
    } catch (error) {
      if (!(error instanceof WorkerModelStepError) || error.code !== EXPIRED) throw error;
      // A Worker that had the task can fail it with any message, this code included.
      const task = await currentTask(host.storage, workflowId).catch(() => undefined);
      throw task?.canceledUntaken === true ? error : new WorkerModelStepError('ambiguous');
    }
  }

  async function generate(
    choice: WorkerModelChoice,
    context: GenerateContext,
  ): Promise<GenerateResponse> {
    const { runId, step: index, signal } = context;
    // Whose work it is can't be known.
    if (runId === undefined) throw new WorkerModelStepError('worker-not-only-yours');
    const canceled = cancellation(signal);
    const host = await Promise.race([ready.promise, canceled]);
    const workflowId = modelWorkflowId(runId, index);
    const task = taskOf(context, choice.model);
    // A run says which Worker it uses all the same when that can't be written now.
    const record = (written: RunWorker | RunWorkerEnding) =>
      host.recordWorker(runId, written).catch(() => {});

    /** What `read` answers. What can't be read now is read again, and never guessed. */
    async function known<Value>(read: () => Promise<Value>): Promise<Value> {
      for (;;) {
        const change = turn.promise;
        const found = await Promise.race([
          read().then(
            (value) => ({ value }),
            () => undefined,
          ),
          canceled,
        ]);
        if (found !== undefined) return found.value;
        await Promise.race([change, canceled]);
      }
    }
    // A step that can't be read may have been sent.
    const stored = () => known(() => host.engine.get(workflowId));
    const before = await stored();
    // Before anything is read of the Worker, and nothing of it is written: a key is told the same
    // whether the Worker is there, was removed or never was.
    if (before === null && (await known(() => host.startedByKey(runId)))) {
      const refused = new WorkerModelStepError('worker-key-run');
      await Promise.race([record({ reason: refused.code }), canceled]);
      throw refused;
    }
    // A step that was sent stays with the Worker it was sent to, whichever its agent has by now.
    let worker = workerOf(host, before) ?? {
      installationId: choice.installationId,
      connection: choice.connection,
      billing: choice.billing,
    };
    await Promise.race([record(worker), canceled]);

    const step: AskedStep = {
      workflowId,
      installationId: worker.installationId,
      started: before !== null,
      expired: gaveUp.get(runId) === workflowId,
    };
    askedSteps.set(runId, step);
    const answered = new AbortController();
    const expiry = Promise.withResolvers<never>();
    // Raced, and left behind by whoever won.
    expiry.promise.catch(() => {});
    let counting: { readonly of: string; readonly stop: AbortController } | undefined;
    /** Counts from the step's first wait on, for its Worker or for its answer, and says what it is. */
    const startCounting = () => {
      const of = step.installationId;
      if (counting?.of === of) return;
      if (counting === undefined) void announceWait(host, runId, answered.signal);
      counting?.stop.abort();
      const stop = new AbortController();
      counting = { of, stop };
      const over = AbortSignal.any([stop.signal, answered.signal, halted.signal]);
      void countAbsence(host, of, over, async () => {
        if (step.started) return giveUpOn(host, workflowId);
        step.expired = true;
        expiry.reject(new WorkerModelStepError(EXPIRED));
      });
    };
    try {
      return await answeredStep(before ?? (await begin()));
    } catch (error) {
      if (error instanceof WorkerModelStepError) await record({ ...worker, reason: error.code });
      throw error;
    } finally {
      answered.abort();
      if (askedSteps.get(runId) === step) askedSteps.delete(runId);
    }

    /** The answer of the step whose workflow is `sent`, once it has one. */
    async function answeredStep(sent: WorkflowState): Promise<GenerateResponse> {
      try {
        const input = same(host, sent, choice, task);
        const asked = workerOf(host, sent);
        // Somebody else sent it meanwhile, to another Worker than this agent has here.
        if (asked !== undefined && !Bun.deepEquals(asked, worker)) {
          worker = asked;
          step.installationId = asked.installationId;
          await Promise.race([record(worker), canceled]);
        }
        startCounting();
        const ended = await outcomeOf(host, input, canceled);
        const response = await responseTo(host, workflowId, ended, input.claim.billingIntent);
        return {
          ...response,
          // The agreed input has no field for it.
          ...(context.maximumTokens === undefined
            ? {}
            : { metadata: { droppedParameters: ['maximumTokens'] } }),
        };
      } catch (error) {
        if (error instanceof WorkerModelStepError) await endWithStep(host, workflowId);
        throw error;
      }
    }

    /** Starts the step's workflow once its Worker is there, or finds the one somebody else started. */
    async function begin(): Promise<WorkflowState> {
      const failure = await startOfStep();
      const begun = await stored();
      if (begun !== null) return begun;
      // Nothing is stored, so nothing was sent, and the start says why. A start somebody else is
      // making says nothing yet.
      const elsewhere = failure === undefined || failure instanceof WorkflowAlreadyExistsError;
      throw elsewhere ? new WorkerModelStepError('ambiguous') : failure;
    }

    /** Asks for the step's workflow, and answers the error that ended in, if any. */
    async function startOfStep(): Promise<unknown> {
      let input: ModelInput;
      try {
        if (step.expired) throw new WorkerModelStepError(EXPIRED);
        const ends = Promise.race([canceled, expiry.promise]);
        const asking = { id: runId!, step: index, task };
        input = await permitted(host, choice, asking, ends, startCounting);
        signal?.throwIfAborted();
        // The limit may have passed since the last look, here or for somebody else who asked for this
        // step. This and the start below are one moment.
        if (step.expired || gaveUp.get(runId!) === workflowId)
          throw new WorkerModelStepError(EXPIRED);
      } catch (error) {
        if (!step.expired || signal?.aborted === true) throw error;
        // Nothing was sent, unless somebody else asked for the same step meanwhile.
        const elsewhere = await stored();
        const starting = starts.get(workflowId);
        if (elsewhere === null && starting === undefined) {
          gaveUp.set(runId!, workflowId);
          throw error;
        }
        step.started = true;
        return starting;
      }
      step.started = true;
      // The engine refuses a second start before the first is stored, so both wait for the first.
      let start = starts.get(workflowId);
      if (start === undefined) {
        start = host.engine
          .start(MODEL_WORKFLOW_TYPE, input, {
            id: workflowId,
            tags: [
              modelWorkflowTag(runId!),
              signed(host.signingKey, dispatcher, workflowId, input),
            ],
          })
          .then(
            () => undefined,
            (error: unknown) => error,
          )
          .finally(() => starts.delete(workflowId));
        starts.set(workflowId, start);
      }
      // Whatever it says: somebody else may have asked first, or it was stored all the same.
      return start;
    }
  }

  /**
   * What the run waits for its Worker for, or `undefined` when it doesn't: the state of its step and
   * its task at this moment. A host that doesn't run the run can't say, and says nothing. Rejects
   * when it can't be read.
   */
  async function waitOf(runId: string): Promise<WorkerWait | undefined> {
    const step = askedSteps.get(runId);
    if (step === undefined) return undefined;
    const host = await ready.promise;
    const { started, installationId, workflowId } = step;
    const { state } = await host.standingOf(installationId);
    const away = state !== 'connected';
    const reason = away ? 'worker-offline' : 'worker-busy';
    const startable = state === 'offline';
    // Read after the Worker's standing, so that one that took the task meanwhile isn't waited for.
    const task = started ? await currentTask(host.storage, workflowId) : undefined;
    const over = askedSteps.get(runId) !== step || step.expired;
    if (over || step.started !== started) return undefined;
    // There, and its step is about to begin.
    if (!started) return away ? { reason, code: 'waiting-offline', startable } : undefined;
    if (task?.state !== 'queued') return undefined;
    if (task.taken) return { reason, code: 'waiting-lost', startable };
    return { reason, code: away ? 'waiting-offline' : 'waiting-busy', startable };
  }

  /**
   * Says that a run's wait began, changed or ended, once for each, while its step is asked for. It
   * is said after {@link waitOf} answers it, so whoever reads the run then finds it.
   */
  async function announceWait(
    host: WorkerModelStepHost,
    runId: string,
    answered: AbortSignal,
  ): Promise<void> {
    const over = AbortSignal.any([answered, halted.signal]);
    const ended = Promise.withResolvers<void>();
    over.addEventListener('abort', () => ended.resolve(), { once: true });
    let said: WorkerWait | undefined;
    while (!over.aborted) {
      const change = turn.promise;
      // What can't be read now is looked at again.
      const now = await waitOf(runId).catch(() => said);
      if (over.aborted) break;
      if (!Bun.deepEquals(now, said)) {
        said = now;
        host.waitChanged(runId);
      }
      await Promise.race([change, ended.promise]);
    }
    if (said !== undefined && !halted.signal.aborted) host.waitChanged(runId);
  }

  function changed(): void {
    const { resolve } = turn;
    turn = Promise.withResolvers();
    resolve();
  }

  return {
    /** For `BureauOptions.modelWorkflow`. */
    modelWorkflow: createModelWorkflow((workflowId) => void follow(workflowId)),
    /** An agent's `generate`, whose every step goes to one Worker. */
    generateOn:
      (choice: WorkerModelChoice): GenerateFunction =>
      (context) =>
        generate(choice, context),
    /** The host has started. Until then every step waits. */
    attach(host: WorkerModelStepHost): void {
      const moved = ({ workflowId }: { readonly workflowId: string | undefined }) => {
        if (workflowId?.startsWith(`${MODEL_WORKFLOW_TYPE}:`) === true) changed();
      };
      host.engine.addEventListener('activity:remote-queued', moved);
      // A Worker took a step's task, so nothing waits for it any more.
      host.engine.addEventListener('task:attempt-transition', moved);
      // A run that was canceled here, so that its step needn't wait for the next look.
      host.engine.addEventListener('workflow:cancelled', changed);
      const over = ({ workflowId }: { readonly workflowId: string }) => gaveUp.delete(workflowId);
      for (const end of ['completed', 'failed', 'cancelled', 'timed-out'] as const)
        host.engine.addEventListener(`workflow:${end}`, over);
      ready.resolve(host);
    },
    waitOf,
    /** `access`, which also gives a step to nobody once its run is over. */
    guarding:
      (access: TaskCommitGuard): TaskCommitGuard =>
      async (request) => {
        const decision = await access(request);
        const { operation, workflowId } = request;
        if (
          decision.status === 'refused' ||
          operation !== 'claim' ||
          workflowId?.startsWith(`${MODEL_WORKFLOW_TYPE}:`) !== true
        )
          return decision;
        const goesOn = await wanted(await ready.promise, workflowId);
        // Once over, its task was just canceled or removed, which is itself what defeats this claim:
        // the claim is written only over the task as it was read before this was asked.
        return { ...decision, conditions: [...(decision.conditions ?? []), ...(goesOn ?? [])] };
      },
    /** Something a step waits for may have changed: a Worker's session, or a peer's stored row. */
    changed,
    /** The host stops. From here nothing a run's end looks like cancels a step. */
    stop(): void {
      stopping = true;
      halted.abort();
    },
  };
}

/** See {@link createWorkerModelSteps}. */
export type WorkerModelSteps = ReturnType<typeof createWorkerModelSteps>;
