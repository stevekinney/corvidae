/**
 * COR-3669: a host whose agent `personal` sends its model steps to one paired Worker, and that
 * Worker as Weft's own client. The client answers what a test says and counts each call it is given,
 * which is every call its account would pay for.
 */
import { ANONYMOUS_LOCAL_OWNER, MODEL_WORKFLOW_TYPE, type TaskInput } from '@lostgradient/bureau';
import {
  createAgent,
  type GenerateContext,
  type GenerateResponse,
  type RetryOptions,
  type Validator,
} from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { decode, RemoteWorker } from '@lostgradient/weft';
import { WEFT_CLAIM_HEADER } from '@lostgradient/worker-host/weft';

import {
  createWorld,
  proof,
  type Key,
  type Peer,
  type World,
  type WorldOptions,
} from './worker-enrollment.test-support.ts';
import {
  createWorkerModelSteps,
  type WorkerModelChoice,
  type WorkerModelSteps,
} from './worker-model-step.ts';
import { announcement, deploymentOf, queueOf } from './worker-presence.test-support.ts';

/** What a test does around a step: ask for it again, or with something else in it. */
export type AroundStep = (
  context: GenerateContext,
  step: (context: GenerateContext) => Promise<GenerateResponse>,
) => Promise<GenerateResponse>;

/** The check of a goal that its second answer meets. */
export const SECOND_ANSWER: Validator = {
  identity: { name: 'second-answer', version: '1' },
  determinism: 'deterministic',
  validate: async ({ attemptIndex }) =>
    attemptIndex === 0
      ? { kind: 'fail', feedback: 'Again.', evidence: [], retryable: true }
      : { kind: 'pass', evidence: [] },
};

/** A host with the agents `personal` and `retrying`. A restart gives it new steps. */
export async function modelWorld(options: WorldOptions = {}) {
  const { host: hostOptions, ...rest } = options;
  const state: {
    steps: WorkerModelSteps | undefined;
    choice: WorkerModelChoice | undefined;
    around: AroundStep | undefined;
  } = { steps: undefined, choice: undefined, around: undefined };
  /** Why each step that failed did. Several reasons share one text. */
  const codes: string[] = [];
  /** What each step that was answered said. */
  const answers: string[] = [];
  const agent = (name: string, changes: { readonly retry?: RetryOptions } = {}) =>
    createAgent({
      name,
      instructions: 'Answer in one word.',
      runTools: false,
      ...changes,
      generate: async (context) => {
        const step = state.steps!.generateOn(state.choice!);
        try {
          const response = await (state.around === undefined
            ? step(context)
            : state.around(context, async (asked) => step(asked)));
          answers.push(response.content);
          return response;
        } catch (error) {
          codes.push(
            error instanceof Error && error.name === 'WorkerModelStepError' && 'code' in error
              ? String(error.code)
              : String(error),
          );
          throw error;
        }
      },
    });
  const agents = {
    personal: agent('personal'),
    retrying: agent('retrying', { retry: { attempts: 3, delay: 0 } }),
  };
  const world = await createWorld({
    solo: true,
    ...rest,
    host: {
      ...hostOptions,
      extraAgents: { agents, validators: [SECOND_ANSWER] },
      // Read at every start.
      get workerModelSteps() {
        state.steps = createWorkerModelSteps();
        return state.steps;
      },
    },
  });
  return Object.assign(world, {
    answers,
    codes,
    steps: () => state.steps!,
    /** Runs `around` in place of every later step. */
    around(around: AroundStep | undefined): void {
      state.around = around;
    },
    /** The Worker, connection, payer and model of every later step. */
    choose(own: Peer, changes: Partial<WorkerModelChoice> = {}): void {
      state.choice = {
        installationId: own.installationId,
        connection: 'openai',
        billing: 'api-key',
        model: 'test-model',
        ...changes,
      };
    },
    /** Starts a run of `personal`, and answers its ID. */
    async ask(
      input: TaskInput = 'Hello?',
      options: { agent?: keyof typeof agents; principal?: string; contextId?: string } = {},
    ): Promise<string> {
      const { agent: name = 'personal', ...start } = options;
      const task = await world.host().bureau.tasks.start(name, input, {
        // What the host states for whoever uses a one-person install.
        principal: ANONYMOUS_LOCAL_OWNER,
        ...start,
      });
      return task.id;
    },
    /** How a run ended: its status, and its answer or the message everyone who reads it is shown. */
    async ending(runId: string) {
      const run = await world.host().bureau.tasks.wait(runId);
      const { content, finishReason, errorMessage } = (run?.result ?? {}) as {
        content?: string;
        finishReason?: string;
        errorMessage?: string;
      };
      return {
        status: run?.status,
        ...(finishReason === 'error' ? { error: errorMessage } : { content }),
      };
    },
  });
}

export type ModelWorld = Awaited<ReturnType<typeof modelWorld>>;

/** What a Worker answers for one completed call. */
export const completed = (
  text = 'Four.',
  usage: object = { inputTokens: 12, outputTokens: 3, cachedInputTokens: 2 },
) => ({ status: 'completed', dispatched: true, output: { text, usage } });

export type Call = {
  readonly operationId: string | undefined;
  readonly claim: unknown;
  readonly task: unknown;
};

/** The paired Worker, connected, answering each call with `answer`. */
export async function modelWorker(
  world: World,
  own: Peer,
  answer: (call: Call) => Promise<unknown> = async () => completed(),
  options: {
    readonly key?: Key;
    readonly models?: readonly string[];
    readonly billing?: 'api-key' | 'plan';
    /** How many tasks it takes at a time. */
    readonly concurrency?: number;
  } = {},
) {
  const { installationId } = own;
  const calls: Call[] = [];
  const worker = new RemoteWorker({
    serverUrl: `ws://127.0.0.1:${world.port()}/v1/tasks/${queueOf(installationId)}/stream`,
    workerId: installationId,
    deploymentName: deploymentOf(installationId),
    buildId: '0.0.0-model',
    headers: proof(options.key ?? own.key),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    capabilities: announcement(own.destination().scopeId, options.models, options.billing),
    workflows: {
      [MODEL_WORKFLOW_TYPE]: {
        name: MODEL_WORKFLOW_TYPE,
        activities: { generate: async () => undefined },
      },
    },
    interceptors: [
      {
        async execute({ headers, input, operationId }) {
          const claim: unknown = JSON.parse(headers.get(WEFT_CLAIM_HEADER) ?? 'null');
          const call = { operationId, claim, task: input };
          calls.push(call);
          return answer(call);
        },
      },
    ],
  });
  await worker.connect();
  return { worker, calls };
}

type StoredTask = {
  readonly operationId: string;
  readonly workflowId: string;
  readonly state: string;
  readonly startedAt?: number;
  /** Until when a `leased` task is offered to nobody else. */
  readonly leaseDeadline?: number;
};

/** Every task of a run's `model` workflows on the ledger. */
export async function tasksOf(world: World, runId: string): Promise<StoredTask[]> {
  const found: StoredTask[] = [];
  for await (const [, bytes] of world.storage().scan('task-ledger:')) {
    const task = decode(bytes) as StoredTask;
    if (task.workflowId.startsWith(`${MODEL_WORKFLOW_TYPE}:${runId}:`)) found.push(task);
  }
  return found;
}

/** Waits until the run's one task is in `state`, and answers it. */
export async function taskIn(world: World, runId: string, state: string): Promise<StoredTask> {
  let found: StoredTask | undefined;
  await waitUntil(
    async () => {
      const tasks = await tasksOf(world, runId);
      found = tasks.find((task) => task.state === state);
      return found !== undefined;
    },
    { message: `a ${state} task of ${runId}` },
  );
  return found!;
}
