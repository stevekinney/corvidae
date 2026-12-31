/**
 * Fixtures for approvals that wait, and for those that wait past their bindings.
 *
 * `createApprovalWorld` is a Bureau whose agent charges a card only with an approval, built as code,
 * as a file or by a plugin, over a store and a clock a test can carry across a restart. The charge is
 * recorded, and no model or provider is called.
 *
 * `Bureau` has no method that sweeps expired reviews: its own maintenance does, on a timer or when
 * a manual host runs `maintain`. `expireReviews` runs that pass at the clock reading a test names and
 * counts what the pass expired.
 *
 * `openServed` serves such a Bureau over A2A to an API key, and closes it after the test.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type AuthenticatedPrincipal,
  principalFromApiKey,
  principalFromUnauthenticatedLocal,
  type Principal,
} from '@lostgradient/backchannel';
import { parseServerSentEventChunk } from '@lostgradient/backchannel/client';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createDefaultRuntimeServices, type RuntimeServices } from '@lostgradient/lifecycle';
import {
  type ChildApprovalOutcome,
  createAgent,
  type GenerateFunction,
  stopWhen,
  type Toolbox,
} from '@lostgradient/operative';
import { type BatchOperation, MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  DEFAULT_WORKFLOW_CLAIM_RENEW_INTERVAL_MS,
  MCP_LEGACY_PROTOCOL_VERSION,
} from '@lostgradient/weft';
import { createTool, createToolbox } from 'armorer';
import { expect, spyOn } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from '../agent-catalog.ts';
import type { ApprovalAuthority } from '../approval-authority.ts';
import { createMemoryAssetStorage } from '../assets/storage';
import type { Bureau } from '../bureau-types/facade.ts';
import type { BureauOptions } from '../bureau-types/options.ts';
import type { PendingReview, ResolveReviewInput } from '../bureau-types/reviews.ts';
import { createBureau } from '../create-bureau.ts';
import { type BureauHandlerOptions, createBureauHandler } from '../http/create-bureau-handler.ts';
import { ownerOfPrincipal } from '../http/owner-predicate.ts';
import { agentFileDirectory } from '../sources/agent-file-directory.ts';
import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import { agentFileText, KNOWN_MODEL } from './agent-file-fixtures.test-support.ts';
import { createVendorCatalog } from './vendor-catalog.test-support.ts';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const APPROVAL_SECRET = 'approval-authority-secret';

/** The owner of the runs the made-up key starts, and of nothing else. */
export const KEY_OWNER = 'api-key:a2a';

/** The person the tests accept, signed in the way a local owner is. */
export const person: Principal = principalFromUnauthenticatedLocal();

/** A key's own principal. */
export const apiKey: Principal = principalFromApiKey({ subject: 'a2a', scopes: [] });

/** The authority the tests set: a day for a key's run, answered by a person, and nothing for others. */
export const dayForKeyRuns: ApprovalAuthority = async (run) =>
  run.startedBy === 'api-key'
    ? { mayAnswer: (principal) => principal === person, lifetimeMilliseconds: DAY }
    : undefined;

/** The same day for a key's run, answered by anyone the Bureau has already let through. */
export const dayForManagers: ApprovalAuthority = async (run) =>
  run.startedBy === 'api-key' ? { mayAnswer: () => true, lifetimeMilliseconds: DAY } : undefined;

/** A member of a workspace, by the credential they present: a browser sign-in, or a key. */
export function memberOf(
  actorId: string,
  options: {
    readonly method?: 'browser-session' | 'api-key';
    readonly owner?: string;
    readonly manages?: boolean;
    readonly actorKind?: 'user' | 'service';
  } = {},
): AuthenticatedPrincipal {
  return {
    ...principalFromApiKey({ subject: actorId, scopes: [] }),
    method: options.method ?? 'browser-session',
    workspace: {
      version: 1,
      workspaceId: 'workspace',
      actorId,
      actorKind: options.actorKind ?? 'user',
      owner: options.owner ?? `owner:${actorId}`,
      membershipRevision: 'revision-1',
      capabilities:
        options.manages === true ? ['workspace:use', 'workspace:manage'] : ['workspace:use'],
    },
  };
}

/** Real services whose clock a test moves ahead at once: the timers stay the process's own. */
export function movableRuntime(): RuntimeServices & { moveTo(milliseconds: number): void } {
  const runtime = createDefaultRuntimeServices();
  let ahead = 0;
  const now = () => runtime.clock.now() + ahead;
  return {
    ...runtime,
    clock: { now, nowISO: () => new Date(now()).toISOString() },
    moveTo: (milliseconds) => {
      ahead = milliseconds;
    },
  };
}

export type AgentKind = 'code' | 'file' | 'plugin';
export const AGENT_KINDS: readonly AgentKind[] = ['code', 'file', 'plugin'];

/**
 * The tool that asks before it runs, and records what it charged. With `asksAgain`, approving the
 * call once makes it ask for a second approval, as a policy that has changed since does. A test that
 * gives the reason itself says when that is: the call runs once the reason it was approved for holds.
 */
export function chargeTool(
  charges: number[],
  asksAgain: boolean | (() => string) = false,
  beforeCharge?: (cents: number) => Promise<void>,
) {
  let evaluations = 0;
  return createTool({
    name: 'charge-card',
    version: '1.0.0',
    description: 'Charge a payment card',
    input: z.object({ cents: z.number() }),
    metadata: { mutates: true },
    ...(asksAgain !== false
      ? {
          policy: {
            beforeExecute: () => {
              evaluations += 1;
              return {
                status: 'needs_approval' as const,
                reason:
                  typeof asksAgain === 'function'
                    ? asksAgain()
                    : `Approval ${Math.min(evaluations, 2)} of 2`,
              };
            },
          },
        }
      : {}),
    async execute({ cents }) {
      await beforeCharge?.(cents);
      charges.push(cents);
      return { charged: cents };
    },
  });
}

export function askingToolbox(
  tool: ReturnType<typeof chargeTool>,
  runtime: RuntimeServices,
): Toolbox {
  return createToolbox([tool], {
    approvalSecret: APPROVAL_SECRET,
    runtime,
    policy: {
      // The agent's own tool asks; what Bureau adds to a run, such as a question, does not.
      beforeExecute: ({ toolName }) =>
        toolName === tool.name
          ? {
              allow: false,
              status: 'needs_approval',
              reason: 'Operator approval required',
              action: { message: 'Approve charge' },
            }
          : undefined,
    },
  }) as unknown as Toolbox;
}

/** Charges once for each message, under a call id of its own, and ends the turn on a call's outcome. */
export function chargesOnce(): GenerateFunction {
  let calls = 0;
  return async ({ step, conversation }) => {
    const answersCall = conversation.getMessages().at(-1)?.role === 'tool-result';
    if (step > 0 || answersCall) return { content: 'Done.', toolCalls: [] };
    calls += 1;
    return {
      content: 'Asking first.',
      toolCalls: [{ id: `charge-${calls}`, name: 'charge-card', arguments: { cents: 4242 } }],
    };
  };
}

export interface ApprovalWorldOptions {
  readonly kind?: AgentKind;
  readonly authority?: ApprovalAuthority | undefined;
  readonly generate?: GenerateFunction;
  /** See {@link chargeTool}. */
  readonly asksAgain?: boolean | (() => string);
  /** Awaited by a charge that runs, before it is recorded. */
  readonly beforeCharge?: (cents: number) => Promise<void>;
  /** A store the test opened and closes; one in memory, with no durable event history, without it. */
  readonly storage?: Storage;
  readonly bureauOptions?: Partial<BureauOptions<AgentDefinitions>>;
}

/** A store, a clock and an agent directory that outlive the Bureaus opened over them. */
export interface ApprovalWorld {
  readonly charges: number[];
  readonly runtime: ReturnType<typeof movableRuntime>;
  readonly storage: Storage;
  readonly agentName: string;
  /** Opens a Bureau over the store, disposing of the one before it. */
  open(overrides?: Partial<ApprovalWorldOptions>): Promise<Bureau<AgentDefinitions>>;
  dispose(): Promise<void>;
}

export async function createApprovalWorld(options: ApprovalWorldOptions): Promise<ApprovalWorld> {
  const kind = options.kind ?? 'code';
  const directory = await mkdtemp(join(tmpdir(), 'bureau-approval-authority-'));
  const agents = join(directory, 'agents');
  await mkdir(agents);
  if (kind === 'file') {
    await writeFile(
      join(agents, 'payer.md'),
      agentFileText({ name: 'Payer', model: KNOWN_MODEL, tools: '[charge-card]', a2a: 'true' }),
    );
  }
  const charges: number[] = [];
  const runtime = movableRuntime();
  const storage = options.storage ?? new MemoryStorage();
  const generate = options.generate ?? chargesOnce();
  const tool = chargeTool(charges, options.asksAgain, options.beforeCharge);
  const payer = () =>
    createAgent({
      name: 'payer',
      generate,
      toolbox: askingToolbox(tool, runtime),
      stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
    });
  let open: Bureau<AgentDefinitions> | undefined;
  return {
    charges,
    runtime,
    storage,
    agentName: kind === 'plugin' ? 'cashier:payer' : 'payer',
    async open(overrides = {}) {
      await open?.dispose();
      open = undefined;
      const authority = 'authority' in overrides ? overrides.authority : options.authority;
      open = await createBureau<AgentDefinitions>({
        id: 'approval-authority-bureau',
        agents: kind === 'code' ? { payer: payer() } : {},
        agentSource: agentFileDirectory(agents, { tools: { 'charge-card': tool } }),
        agentApprovalSecret: APPROVAL_SECRET,
        ...(kind === 'plugin'
          ? {
              plugins: [
                {
                  descriptor: definePlugin({
                    name: 'cashier',
                    version: '1.0.0',
                    description: 'A plugin with an agent.',
                    setup: () => ({ agents: [{ name: 'payer', agent: payer() }] }),
                  }),
                  source: 'package' as const,
                  location: '@example/cashier',
                },
              ],
            }
          : {}),
        storage,
        durable: true,
        runtime,
        // The clock an approval's expiry is signed and read on.
        displayClock: runtime.clock,
        assets: { storage: createMemoryAssetStorage() },
        models: { catalog: createVendorCatalog().descriptors, generate: () => generate },
        ...options.bureauOptions,
        ...overrides.bureauOptions,
        ...(authority === undefined ? {} : { approvalAuthority: authority }),
      });
      return open;
    },
    async dispose() {
      await open?.dispose();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** What a served operation answered: its result, or the fault's HTTP status and reason. */
export type Answer = {
  // Read back from the wire: each test asserts the shape it needs.
  readonly result?: any;
  readonly error?: {
    readonly message: string;
    readonly data?: { readonly httpStatus?: number; readonly reason?: string };
  };
};

/** The Bureau's own handler, called as one of `callers` by name, over JSON-RPC, MCP or a raw request. */
export function serveCallers(
  bureau: Bureau<AgentDefinitions>,
  callers: Readonly<Record<string, AuthenticatedPrincipal>>,
  // `false` leaves AG-UI out, for a Bureau without the durable engine it needs.
  {
    agUi = {},
    ...options
  }: Omit<Partial<BureauHandlerOptions>, 'agUi'> & {
    readonly agUi?: NonNullable<BureauHandlerOptions['agUi']> | false;
  } = {},
) {
  const handler = createBureauHandler(bureau, {
    ...(agUi === false ? {} : { agUi }),
    mcp: {},
    ...options,
    authenticateRequest: async (request) => {
      const principal = callers[request.headers.get('x-caller') ?? ''];
      return principal === undefined || principal.method === 'stdio-local'
        ? new Response(null, { status: 401 })
        : { method: principal.method, principal };
    },
  });
  const post = (who: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    handler(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller': who, ...headers },
        body: JSON.stringify(body),
      }),
    );
  return {
    handler,
    post,
    rpc: async (who: string, method: string, params: unknown = {}): Promise<Answer> => {
      const response = await post(who, '/jsonrpc', { jsonrpc: '2.0', id: 1, method, params });
      return (await response.json()) as Answer;
    },
    /** The text of what an MCP client reads of a `tools/call`. */
    mcp: async (who: string, name: string, input: unknown): Promise<string> => {
      const response = await post(
        who,
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } },
        {
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': MCP_LEGACY_PROTOCOL_VERSION,
        },
      );
      return response.text();
    },
  };
}

/** Starts a run the way a key does: its owner is the key's, and its record says a key began it. */
export async function startAsKey(bureau: Bureau, agentName = 'payer'): Promise<string> {
  const run = await bureau.tasks.start(agentName, 'Charge it', {
    principal: KEY_OWNER,
    startedBy: 'api-key',
  });
  return run.id;
}

/** Opens an approval a child run of `runId` asks for, and keeps what the child is answered. */
export async function askForChild(
  bureau: Bureau,
  runId: string,
): Promise<{ readonly id: string; readonly answers: ChildApprovalOutcome[] }> {
  const answers: ChildApprovalOutcome[] = [];
  void bureau.childApprovals
    .request({
      parentRunId: runId,
      childRunId: 'codex-1',
      requestId: '7',
      protocol: 'codex',
      action: 'command',
      command: 'ls',
      cwd: '/work',
      reason: 'look around',
      prompt: 'Codex asks to run ls',
      signal: new AbortController().signal,
    })
    .then((answer) => answers.push(answer));
  const id = `child-approval:${runId}:codex-1:7`;
  await waitUntil(() => bureau.reviews.list().some((review) => review.id === id), {
    message: 'the child’s approval to be listed',
  });
  return { id, answers };
}

/** Decides `reviewId` as `reviewer`, the way a caller of the Bureau with a verified principal does. */
export function decide(
  bureau: Bureau,
  reviewId: string,
  reviewer: Principal | undefined,
  input: Partial<ResolveReviewInput> = {},
): ReturnType<Bureau['reviews']['resolve']> {
  return bureau.reviews.resolve({
    id: reviewId,
    decision: 'approve',
    principal:
      (reviewer === undefined ? undefined : ownerOfPrincipal(reviewer)) ?? 'anonymous:local',
    ...(reviewer === undefined ? {} : { reviewer }),
    ...input,
  });
}

/**
 * Runs one durable maintenance pass at `now` (the runtime clock when omitted) and resolves how
 * many reviews the pass moved to `expired`, counted as the `review.expired` events it dispatched.
 */
export async function expireReviews(bureau: Bureau, now?: number): Promise<number> {
  let expired = 0;
  const count = () => {
    expired += 1;
  };
  bureau.addEventListener('review.expired', count);
  try {
    await bureau.maintain(now);
  } finally {
    bureau.removeEventListener('review.expired', count);
  }
  return expired;
}

/** The approval `runId` waits on, once it is listed. */
export async function approvalOf(bureau: Bureau, runId: string): Promise<PendingReview> {
  let found: PendingReview | undefined;
  await waitUntil(
    () => {
      found = bureau.reviews.list().find((review) => review.runId === runId);
      return found !== undefined;
    },
    { message: 'the approval to be listed' },
  );
  return found!;
}

// A JSON-RPC body read back from the wire: each test asserts the shape it needs.
export type Json = any;

export const WORKING = 'TASK_STATE_WORKING';
export const INPUT_REQUIRED = 'TASK_STATE_INPUT_REQUIRED';
export const CANCELED = 'TASK_STATE_CANCELED';
export const COMPLETED = 'TASK_STATE_COMPLETED';
export const FAILED = 'TASK_STATE_FAILED';

/**
 * What each A2A test leaves open, closed after it in reverse order by {@link cleanUp}, which each
 * test file calls from its own `afterEach`: one registered here would belong to the first file alone.
 */
export const cleanups: Array<() => Promise<void> | void> = [];
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
}

export const question = (signalName = 'which') => ({
  id: `ask-${signalName}`,
  name: 'requestHumanInput',
  arguments: { signalName, prompt: 'Which card?' },
});
export const charge = { id: 'charge-1', name: 'charge-card', arguments: { cents: 4242 } };

/** Asks a question, then ends the turn with the answer it was given. */
export function asksFirst(): GenerateFunction {
  let calls = 0;
  return async () => {
    calls += 1;
    return calls === 1
      ? { content: '', toolCalls: [question()] }
      : { content: 'Done.', toolCalls: [] };
  };
}

/** A Bureau served over A2A to one API key, whose agent charges a card only with an approval. */
export interface Served {
  readonly world: ApprovalWorld;
  readonly bureau: Bureau<AgentDefinitions>;
  /** One A2A method, as the key. */
  rpc(method: string, params: Json, headers?: Record<string, string>): Promise<Json>;
  /** Sends a message and answers with its task at once. */
  start(text?: string, headers?: Record<string, string>): Promise<Json>;
  /** Answers an approval in its chat, as the key, and reads the whole stream that follows. */
  resumeInChat(contextId: string, review: string): Promise<string>;
  /** Every `result` a stream sends, collected as they come. */
  follow(method: string, params: Json, headers?: Record<string, string>): Promise<Json[]>;
  /** Closes this Bureau and serves another over the same store, as a host that restarts does. */
  reopen(overrides?: Partial<ApprovalWorldOptions>): Promise<Served>;
}

let messages = 0;
export const message = (text: string, extra: Json = {}): Json => {
  messages += 1;
  return { messageId: `held-${messages}`, role: 'ROLE_USER', parts: [{ text }], ...extra };
};

/** Serves `bureau` over A2A to the key. */
function serveOverA2A(
  world: ApprovalWorld,
  bureau: Bureau<AgentDefinitions>,
): Omit<Served, 'reopen'> {
  const { post } = serveCallers(
    bureau,
    { key: apiKey as AuthenticatedPrincipal },
    { publicUrl: 'http://localhost', a2aAgents: [world.agentName] },
  );
  const request = (method: string, params: Json, headers: Record<string, string> = {}) =>
    post(
      'key',
      `/a2a/${world.agentName}`,
      { jsonrpc: '2.0', id: 1, method, params },
      { 'A2A-Version': '1.0', ...headers },
    );
  const rpc = async (method: string, params: Json, headers?: Record<string, string>) => {
    const response = await request(method, params, headers);
    return response.json();
  };
  return {
    world,
    bureau,
    rpc,
    start: async (text = 'Charge it', headers) => {
      const sent: Json = await rpc(
        'SendMessage',
        { message: message(text), configuration: { returnImmediately: true } },
        headers,
      );
      return sent.result.task;
    },
    resumeInChat: async (contextId, review) => {
      const response = await post(
        'key',
        `/ag-ui/agents/${world.agentName}/run`,
        {
          threadId: contextId,
          runId: `resume-${review}`,
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
          resume: [{ interruptId: review, status: 'resolved', payload: { decision: 'approve' } }],
        },
        { accept: 'text/event-stream' },
      );
      return response.text();
    },
    follow: async (method, params, headers) => {
      const response = await request(method, params, headers);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      cleanups.push(() => reader.cancel().catch(() => undefined));
      const results: Json[] = [];
      void (async () => {
        const decoder = new TextDecoder();
        let unfinished = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          const text = decoder.decode(chunk.value, { stream: true });
          const { frames, remainder } = parseServerSentEventChunk(text, unfinished);
          unfinished = remainder;
          for (const { data } of frames) results.push(JSON.parse(data).result ?? {});
        }
      })().catch(() => undefined);
      return results;
    },
  };
}

/**
 * Opens an approval world served over A2A, over its own SQLite store or over one in memory with no
 * durable event history, and closes it after the test.
 */
export async function openServed(
  options: ApprovalWorldOptions & { readonly durableHistory?: boolean } = {},
): Promise<Served> {
  const { durableHistory = true, ...rest } = options;
  const fixture = durableHistory
    ? createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() })
    : undefined;
  if (fixture !== undefined) cleanups.push(() => fixture.dispose());
  const world = await createApprovalWorld({
    authority: dayForKeyRuns,
    ...(fixture === undefined ? {} : { storage: fixture.storage }),
    ...rest,
  });
  cleanups.push(() => world.dispose());
  const open = async (overrides?: Partial<ApprovalWorldOptions>): Promise<Served> => ({
    ...serveOverA2A(world, await world.open(overrides)),
    reopen: open,
  });
  return open();
}

/** The state each streamed event says the task is in, artifacts left out. */
export const statesOf = (results: readonly Json[]): string[] =>
  results
    .map((result) => result.task?.status?.state ?? result.statusUpdate?.status?.state)
    .filter((state) => state !== undefined);

/** Nothing the caller reads names the approval, its call or its tool. */
export function expectNoCall(value: unknown): void {
  const text = JSON.stringify(value);
  for (const name of ['charge-card', 'charge-1', 'approval:', 'codex-1', 'Operator approval']) {
    expect(text).not.toContain(name);
  }
}

export async function readTask(
  served: Pick<Served, 'rpc'>,
  id: string,
  headers?: Record<string, string>,
): Promise<Json> {
  const answer = await served.rpc('GetTask', { id }, headers);
  return answer.result;
}

/** The task once it reads as `state`. */
export async function taskIn(
  served: Pick<Served, 'rpc'>,
  id: string,
  state: string,
): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      task = await readTask(served, id);
      return task.status.state === state;
    },
    { message: `the task to read ${state}` },
  );
  return task;
}

/** A task held by its tool approval. */
export async function heldTask(
  served: Served,
): Promise<{ id: string; contextId: string; review: string }> {
  const task = await served.start();
  const review = await approvalOf(served.bureau, task.id);
  return { id: task.id, contextId: task.contextId, review: review.id };
}

/** What the agent was shown of its latest tool call, each time it was asked to go on. */
export type Seen = Array<{ readonly outcome: string | undefined; readonly content: unknown }>;

/** Asks to charge, then says what came of it. Each later turn keeps what the agent was shown. */
export function chargesThenReports(seen: Seen = []): GenerateFunction {
  let calls = 0;
  return async ({ conversation }) => {
    const result = conversation.getMessages().at(-1)?.toolResult;
    if (result === undefined) {
      calls += 1;
      return { content: 'Asking first.', toolCalls: [{ ...charge, id: `charge-${calls}` }] };
    }
    seen.push({ outcome: result.outcome, content: result.content });
    return { content: `It ended as ${result.outcome}.`, toolCalls: [] };
  };
}

/** Asks to charge `times` times, one turn after another, then says how many it asked for. */
export function chargesTimes(times: number, seen: Seen = []): GenerateFunction {
  let calls = 0;
  return async ({ conversation }) => {
    const result = conversation.getMessages().at(-1)?.toolResult;
    if (result !== undefined) seen.push({ outcome: result.outcome, content: result.content });
    calls += 1;
    return calls <= times
      ? { content: 'Asking.', toolCalls: [{ ...charge, id: `charge-${calls}` }] }
      : { content: `Asked ${times} times.`, toolCalls: [] };
  };
}

/** A promise a test settles, settled after the test in any case so nothing waits on it. */
export function gate(): { readonly opened: Promise<void>; open(): void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  cleanups.push(() => open());
  return { opened, open: () => open() };
}

/** {@link chargesThenReports}, whose turn after the approval waits for `opened`. */
export function heldAfterApproval(opened: Promise<void>, seen: Seen = []): GenerateFunction {
  const generate = chargesThenReports(seen);
  return async (context) => {
    if (context.conversation.getMessages().at(-1)?.toolResult !== undefined) await opened;
    return generate(context);
  };
}

/** Where a session keeps the continuations of its tasks. */
export const TASK_CONTINUATIONS_METADATA_KEY = 'taskContinuations';

/** When a tool approval runs out, as its signed binding says. */
export const deadlineOf = (review: Json): number => review.approval.approvalBinding.expiresAt;

export const textOf = (task: Json): string => task.status.message?.parts?.[0]?.text;

/** The state the caller reads of its task. */
export async function stateOf(served: Pick<Served, 'rpc'>, id: string): Promise<string> {
  const task = await readTask(served, id);
  return task.status.state;
}

/** Every run of the context, the ones that continue a task included. */
export async function runsOf(served: Pick<Served, 'bureau'>, contextId: string): Promise<string[]> {
  const { sessionStore, taskRegistry } = served.bureau.internals;
  const session = await sessionStore!.load(contextId);
  return [...(await taskRegistry.taskIdsOfContext(contextId, session!.incarnation))];
}

/** What the session keeps of the task's continuation. */
export async function keptOf(
  served: Pick<Served, 'bureau'>,
  contextId: string,
  id: string,
): Promise<Json> {
  const session = await served.bureau.internals.sessionStore!.load(contextId);
  return (session?.metadata[TASK_CONTINUATIONS_METADATA_KEY] as Json)?.[id];
}

/** The run that continues the task `id`, once it is there. */
export async function nextRunOf(served: Served, contextId: string, id: string): Promise<string> {
  let next: string | undefined;
  await waitUntil(
    async () => {
      const runIds = await runsOf(served, contextId);
      next = runIds.find((run) => run !== id);
      return next !== undefined;
    },
    { message: 'the agent to go on' },
  );
  return next!;
}

/** Lets the approvals of `served` run out, and the pass that expires them run. */
export async function expire(served: Pick<Served, 'bureau' | 'world'>): Promise<void> {
  served.world.runtime.moveTo(DAY + 60_000);
  await served.bureau.maintain();
}

export type Settled = 'approved' | 'denied' | 'expired';
export const SETTLED: readonly Settled[] = ['approved', 'denied', 'expired'];

export function settle(
  served: Pick<Served, 'bureau' | 'world'>,
  review: string,
  settled: Settled,
): Promise<unknown> {
  if (settled === 'expired') return expire(served);
  return decide(
    served.bureau,
    review,
    person,
    settled === 'approved' ? {} : { decision: 'deny', reason: 'Private: over the budget' },
  );
}

export const EXPIRED = 'The approval expired before anyone answered it.';
export const INTERRUPTED =
  'The approval was answered, but the host stopped before the outcome was saved. The call may have run.';

/** What one write changes, as text. */
function writtenBy(operations: readonly BatchOperation[]): string {
  const decoder = new TextDecoder();
  return operations
    .map((operation) =>
      operation.type === 'put' ? `${operation.key} ${decoder.decode(operation.value)}` : '',
    )
    .join('\n');
}

/** The writes that compare nothing, which a stopped host's never reach the store. */
const PLAIN_WRITES: ReadonlySet<string | symbol> = new Set([
  'put',
  'delete',
  'batch',
  'deletePrefix',
  'deleteRange',
]);

/**
 * A store one host writes through, so a test decides when that host stops and what it was doing.
 * Another host opens `shared`, the same store as it goes on, or what `stop` kept of it. The store is
 * one of SQLite's own, or the `shared` one a test opened and closes.
 */
export function stoppingStore(shared?: Storage) {
  const open = () => {
    const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
    cleanups.push(() => fixture.dispose());
    return fixture.storage;
  };
  const target = shared ?? open();
  let side: 'before' | 'after' | undefined;
  let gone = false;
  let refused: { matches(written: string): boolean; times: number } | undefined;
  let held:
    | {
        matches(written: string): boolean;
        reach(): void;
        opened: Promise<void>;
        failing: boolean;
      }
    | undefined;
  let leaving: { after(written: string): boolean; reach(): void } | undefined;
  let kept: Storage | undefined;

  async function stop(): Promise<Storage> {
    if (kept !== undefined) return kept;
    const copy = open();
    const entries: BatchOperation[] = [];
    for await (const [key, value] of target.scan('')) entries.push({ type: 'put', key, value });
    for (let from = 0; from < entries.length; from += 100) {
      await copy.batch(entries.slice(from, from + 100));
    }
    kept = copy;
    return copy;
  }

  /** Whether these operations are the write that says a task is owed its run. */
  const savesIntent = (operations: readonly BatchOperation[]): boolean => {
    const written = writtenBy(operations);
    return written.includes(TASK_CONTINUATIONS_METADATA_KEY) && written.includes('"owed"');
  };
  const watched = async <T>(operations: BatchOperation[], write: () => Promise<T>): Promise<T> => {
    if (refused?.matches(writtenBy(operations)) === true) {
      refused.times -= 1;
      if (refused.times <= 0) refused = undefined;
      throw new Error('The store refused this write.');
    }
    if (held?.matches(writtenBy(operations)) === true) {
      const holding = held;
      held = undefined;
      holding.reach();
      await holding.opened;
      if (holding.failing) throw new Error('The store refused this write.');
      if (gone) throw new Error('This host has stopped.');
    }
    const chosen = kept === undefined && side !== undefined && savesIntent(operations);
    if (chosen && side === 'before') await stop();
    const answer = await write();
    if (chosen && side === 'after') await stop();
    if (leaving !== undefined && !gone && leaving.after(writtenBy(operations))) {
      gone = true;
      leaving.reach();
    }
    return answer;
  };
  const storage = new Proxy(target, {
    get(base, property) {
      if (gone && property === 'conditionalBatch') {
        return async () => {
          throw new Error('This host has stopped.');
        };
      }
      if (gone && PLAIN_WRITES.has(property)) return async () => undefined;
      if (property === 'put') {
        return (...values: Parameters<Storage['put']>) =>
          watched([{ type: 'put', key: values[0], value: values[1] }], () => base.put(...values));
      }
      if (property === 'delete') {
        return (...values: Parameters<Storage['delete']>) =>
          watched([{ type: 'delete', key: values[0] }], () => base.delete(...values));
      }
      if (property === 'batch') {
        return (operations: BatchOperation[]) => watched(operations, () => base.batch(operations));
      }
      if (property === 'conditionalBatch') {
        return (...values: Parameters<NonNullable<Storage['conditionalBatch']>>) =>
          watched(values[1], () => base.conditionalBatch!(...values));
      }
      const member = Reflect.get(base, property) as unknown;
      return typeof member === 'function' ? (member.bind(base) as unknown) : member;
    },
  });
  return {
    storage,
    stop,
    shared: target,
    /** The host is gone from here on: nothing it does reaches the store any more. */
    leave() {
      gone = true;
    },
    /** {@link leave}, once a write that `matches` has landed. Resolves when the host is gone. */
    leaveAfter(matches: (written: string) => boolean): Promise<void> {
      const { opened, open: reach } = gate();
      leaving = { after: matches, reach };
      return opened;
    },
    /** Refuses the next write that `matches`, or as many as `times` says. */
    refuse(matches: (written: string) => boolean, times = 1) {
      refused = { matches, times };
    },
    /** How many more writes the last {@link refuse} turns down. */
    stillRefused: () => refused?.times ?? 0,
    /** Holds the next write that `matches` until the test opens it, or has it refused. */
    hold(matches: (written: string) => boolean): {
      readonly reached: Promise<void>;
      open(): void;
      refuse(): void;
    } {
      const reached = gate();
      const { opened, open: release } = gate();
      const holding = { matches, reach: reached.open, opened, failing: false };
      held = holding;
      return {
        reached: reached.opened,
        open: release,
        refuse() {
          holding.failing = true;
          release();
        },
      };
    },
    /** Stops the host on this side of the write that keeps an intent. */
    stopAt(chosen: 'before' | 'after') {
      side = chosen;
    },
    /** What the stopped host left. */
    async left(): Promise<Storage> {
      await waitUntil(() => kept !== undefined, { message: 'the host to stop' });
      return kept!;
    },
  };
}

/** Another host over what a stopped one left, once its lease has run out. */
export async function nextWorld(
  storage: Storage,
  options: Partial<ApprovalWorldOptions>,
  ahead = 60_000,
): Promise<ApprovalWorld> {
  const world = await createApprovalWorld({ authority: dayForKeyRuns, ...options, storage });
  cleanups.push(() => world.dispose());
  world.runtime.moveTo(ahead);
  return world;
}

/** {@link nextWorld}, served to the key. */
export async function nextHost(
  ...values: Parameters<typeof nextWorld>
): Promise<Omit<Served, 'reopen'>> {
  const world = await nextWorld(...values);
  return serveOverA2A(world, await world.open());
}

/**
 * Opens a host, and hands back the round of its engine in which it takes over the workflows a
 * stopped host held. A test runs that round itself, where the engine's own comes every few seconds.
 */
export async function withTakeover<Opened extends object>(
  open: () => Promise<Opened>,
): Promise<Opened & { takeOver(): void }> {
  const rounds: Array<() => void> = [];
  const schedule = globalThis.setInterval;
  const intervals = spyOn(globalThis, 'setInterval').mockImplementation(((
    run: () => void,
    every: number,
    ...rest: unknown[]
  ) => {
    if (every === DEFAULT_WORKFLOW_CLAIM_RENEW_INTERVAL_MS) rounds.push(run);
    return schedule(run, every, ...(rest as []));
  }) as typeof setInterval);
  try {
    return Object.assign(await open(), {
      takeOver: () => {
        for (const round of rounds) round();
      },
    });
  } finally {
    intervals.mockRestore();
  }
}
