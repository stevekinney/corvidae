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
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createDefaultRuntimeServices, type RuntimeServices } from '@lostgradient/lifecycle';
import {
  type ChildApprovalOutcome,
  createAgent,
  type GenerateFunction,
  stopWhen,
  type Toolbox,
} from '@lostgradient/operative';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { MCP_LEGACY_PROTOCOL_VERSION } from '@lostgradient/weft';
import { createTool, createToolbox } from 'armorer';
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
function movableRuntime(): RuntimeServices & { moveTo(milliseconds: number): void } {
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
 * call once makes it ask for a second approval, as a policy that has changed since does.
 */
export function chargeTool(
  charges: number[],
  asksAgain = false,
  beforeCharge?: (cents: number) => Promise<void>,
) {
  let evaluations = 0;
  return createTool({
    name: 'charge-card',
    version: '1.0.0',
    description: 'Charge a payment card',
    input: z.object({ cents: z.number() }),
    metadata: { mutates: true },
    ...(asksAgain
      ? {
          policy: {
            beforeExecute: () => {
              evaluations += 1;
              return {
                status: 'needs_approval' as const,
                reason: `Approval ${Math.min(evaluations, 2)} of 2`,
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

/** Charges once in each turn, under a call id of its own, then ends the turn. */
export function chargesOnce(): GenerateFunction {
  let calls = 0;
  return async ({ step }) => {
    if (step > 0) return { content: 'Done.', toolCalls: [] };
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
  readonly asksAgain?: boolean;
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
