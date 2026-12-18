/**
 * COR-3187: child agents on Temporal, the Worker's part. A step's child-run tools run nothing: each
 * leaves its call for the Workflow, which answers it between steps. Before the Workflow starts a
 * child, `bureauPrepareChildAgent` pins the child's definition and checks Weft's delegation limits
 * (`BureauOptions.children.delegation.rootAuthority`): levels below the root, and the
 * `concurrentChildren` and `totalDescendants` budgets, counted across the whole tree in a ledger
 * every Worker reaches.
 */
import { sha256HexSync } from '@lostgradient/cryptography';
import type { AgentInput } from '@lostgradient/operative';
import type { ConditionalTextValueStore } from '@lostgradient/storage';
import { ApplicationFailure } from '@temporalio/client';
import { createTool, type AnyToolbox, type Tool, type ToolContext } from 'armorer';

import type { AssetService } from '../assets/types';
import { canonicalJson } from '../canonical-json';
import { CHILD_RUN_TOOL_SHAPES, dispatchRefusal, withDispatchAssets } from '../child-run-tools';
import { BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION } from '../plugins/bureau-plugin';
import { pluginTool } from '../plugins/plugin-tools';
import type {
  ChildCallRequest,
  ChildPreparation,
  ChildPreparationRequest,
  ChildReleaseRequest,
  DeferredChildCall,
  SessionSeed,
  TemporalAgentDefinition,
} from './contract';

/**
 * The store a Worker keeps each delegation tree's budget in (COR-3187): one text value per tree,
 * changed only by a compare-and-swap, so Workers that reserve for one tree at once never both pass
 * a ceiling. `textValueStore` over a database every Worker reaches is one.
 */
export type TemporalDelegationLedger = Pick<ConditionalTextValueStore, 'get' | 'conditionalBatch'>;

/** The limits Weft's `BureauOptions.children.delegation.rootAuthority` sets, for a Temporal Worker. */
export interface TemporalDelegationLimits {
  /** Levels below a root Run: a Run at the last level may dispatch no child (`depth-exhausted`). */
  readonly levels: number;
  readonly budget?: {
    /** Children of one Run that may hold a slot at once (`budget-exhausted` beyond it). */
    readonly concurrentChildren?: number | undefined;
    /** Children ever started under one Run, at any depth below it (`budget-exhausted` beyond it). */
    readonly totalDescendants?: number | undefined;
  };
}

/** A Worker's child agents (COR-3187). */
export interface TemporalChildAgentOptions {
  /**
   * Pins the definition a child of `agentName` runs, as the host's `resolveAgent` does for a
   * start; `undefined` refuses the dispatch `unknown-agent`, as Weft refuses an agent its catalog
   * does not hold. A dispatch is first checked against the calling agent's `children`, which the
   * Worker's `resolveAgent` returns with the pinned revision.
   */
  readonly resolveAgent: (
    request: { readonly scope: string; readonly principal: string; readonly agentName: string },
    signal: AbortSignal,
  ) => TemporalAgentDefinition | undefined | Promise<TemporalAgentDefinition | undefined>;
  /** Weft's delegation limits. Left out, as on a Weft Bureau without delegation, none apply. */
  readonly rootAuthority?: TemporalDelegationLimits;
  /**
   * The ledger every Worker counts a tree's budget in. Required when `rootAuthority` sets a
   * budget: without it, no Worker could count the tree's children another Worker started.
   */
  readonly ledger?: TemporalDelegationLedger;
}

/** Checks a Worker's child options when it is composed, so a budget never goes uncounted. */
export function checkChildAgentOptions(options: TemporalChildAgentOptions | undefined): void {
  if (options === undefined) return;
  const limits = options.rootAuthority;
  if (limits === undefined) return;
  const counts = [
    limits.levels,
    limits.budget?.concurrentChildren,
    limits.budget?.totalDescendants,
  ];
  if (counts.some((count) => count !== undefined && !(Number.isInteger(count) && count >= 0))) {
    throw new TypeError('Delegation levels and budgets must be whole numbers of at least zero.');
  }
  if (budgeted(limits) && options.ledger === undefined) {
    throw new TypeError('A delegation budget needs a ledger that every Worker reaches.');
  }
}

function budgeted(limits: TemporalDelegationLimits): boolean {
  return (
    limits.budget?.concurrentChildren !== undefined || limits.budget?.totalDescendants !== undefined
  );
}

/** The pending row a child-run call leaves in its step until the Workflow answers it. */
const PENDING = { status: 'pending' } as const;

/** The IDs of the five child-run tools, as Bureau's plugin contributes them, versions included. */
let childToolIds: ReadonlySet<string> | undefined;

/** Whether `name` reaches one of the child-run tools in `toolbox`. */
export function isChildRunTool(toolbox: AnyToolbox | undefined, name: string): boolean {
  childToolIds ??= new Set(
    createDeferredChildTools({ allowed: [], principal: '', assets: undefined }).tools.map(
      (tool) => tool.id,
    ),
  );
  const id = toolbox?.getTool(name)?.id;
  return id !== undefined && childToolIds.has(id);
}

function isSeed(value: unknown): value is SessionSeed {
  return (
    typeof value === 'string' ||
    Array.isArray(value) ||
    (typeof value === 'object' && value !== null && 'conversation' in value)
  );
}

/**
 * The five child-run tools for one step of a Run that may dispatch `allowed` agents, and the calls
 * they leave for the Workflow, in the order the step's calls ran. A dispatch outside `allowed`, or
 * one whose assets cannot be added, is answered here, as Weft's tool answers it, and leaves nothing.
 */
export function createDeferredChildTools(options: {
  readonly allowed: readonly string[];
  readonly principal: string;
  readonly assets: AssetService | undefined;
}): { readonly tools: readonly Tool[]; readonly deferred: () => readonly DeferredChildCall[] } {
  const deferred = new Map<string, ChildCallRequest>();
  const defer = (context: ToolContext | undefined, request: ChildCallRequest) => {
    const callId = context?.meta?.callId;
    if (typeof callId !== 'string' || callId === '') {
      throw new Error('A child-run call carries no call ID, so its Workflow cannot answer it.');
    }
    deferred.set(callId, request);
    return PENDING;
  };
  const tools = [
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.dispatch,
      execute: async (input, context) => {
        if (!options.allowed.includes(input.agent)) return dispatchRefusal(input.agent);
        const prepared = await withDispatchAssets(input.input as AgentInput, input.assets, {
          service: options.assets,
          owner: async () => options.principal,
        });
        if (!('input' in prepared)) return prepared;
        if (!isSeed(prepared.input)) {
          throw new TypeError('A child input must be a message, content parts or a conversation.');
        }
        return defer(context, {
          kind: 'dispatch',
          agent: input.agent,
          input: prepared.input,
          parentCancellation: input.parentCancellation ?? 'cascade',
        });
      },
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.list,
      execute: async (_input, context) => defer(context, { kind: 'list' }),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.get,
      execute: async (input, context) =>
        defer(context, { kind: 'get', childRunId: input.childRunId }),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.wait,
      execute: async (input, context) =>
        defer(context, { kind: 'wait', childRunId: input.childRunId }),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.cancel,
      execute: async (input, context) =>
        defer(context, { kind: 'cancel', childRunId: input.childRunId }),
    }),
  ].map((tool) => pluginTool(tool, BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION));
  return {
    tools,
    deferred: () => [...deferred].map(([callId, request]) => ({ callId, request })),
  };
}

/** One child's place in a tree's ledger record. */
interface Reservation {
  readonly child: string;
  readonly parent: string;
  /** The Runs above the child, nearest first. */
  readonly ancestors: readonly string[];
  readonly released: boolean;
}

function ledgerKey(scope: string, tree: string): string {
  return canonicalJson(['bureau-temporal/delegation', 1, scope, tree]);
}

function decodeLedger(text: string | null): Reservation[] {
  if (text === null) return [];
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { reservations?: unknown }).reservations)
  ) {
    throw ApplicationFailure.nonRetryable(
      'The delegation ledger holds a record Bureau cannot read.',
      'BUREAU_DELEGATION_LEDGER_UNREADABLE',
    );
  }
  return (parsed as { reservations: Reservation[] }).reservations;
}

/** The ID Weft gives the grant a Run delegates under: the root's, or a child's own. */
function grantOf(tree: string, run: string): string {
  return run === tree ? `delegation:root:${tree}` : `delegation:${run}`;
}

/** How many times a reservation rereads the tree after another Worker changed it first. */
const LEDGER_ATTEMPTS = 32;

/**
 * Changes a tree's ledger record with a compare-and-swap, rereading it after another Worker's
 * change, until `change` answers a decision. A decision with no `next` writes nothing.
 */
async function changeLedger<T>(
  ledger: TemporalDelegationLedger,
  key: string,
  change: (reservations: readonly Reservation[]) => {
    readonly answer: T;
    readonly next?: readonly Reservation[];
  },
): Promise<T> {
  for (let attempt = 0; attempt < LEDGER_ATTEMPTS; attempt += 1) {
    const current = await ledger.get(key);
    const { answer, next } = change(decodeLedger(current));
    if (next === undefined) return answer;
    const written = await ledger.conditionalBatch(
      [{ key, expectedValue: current }],
      [{ type: 'set', key, value: JSON.stringify({ version: 1, reservations: next }) }],
    );
    if (written) return answer;
  }
  // Retried by Temporal: every reread found the tree changed by another Worker.
  throw ApplicationFailure.retryable(
    'The delegation ledger kept changing under the reservation.',
    'BUREAU_DELEGATION_LEDGER_CONTENDED',
  );
}

/**
 * Pins a child's definition and checks Weft's delegation limits before the Workflow starts it, in
 * Weft's order: the agent, then the levels, then the immediate parent's `concurrentChildren` and
 * each ancestor's `totalDescendants`. A reservation is idempotent by the child's Workflow ID, so a
 * retry answers the slot the child already holds, and a refusal writes nothing.
 */
export async function prepareChildAgent(
  request: ChildPreparationRequest,
  options: TemporalChildAgentOptions | undefined,
  signal: AbortSignal,
): Promise<ChildPreparation> {
  const definition = await options?.resolveAgent(
    { scope: request.scope, principal: request.principal, agentName: request.agentName },
    signal,
  );
  if (definition === undefined) {
    return {
      status: 'rejected',
      code: 'unknown-agent',
      reason: `Unknown agent "${request.agentName}"`,
    };
  }
  const childWorkflowId = childWorkflowIdOf(request);
  const named = {
    definition,
    childWorkflowId,
    digest: sha256HexSync(
      canonicalJson(['bureau-temporal/child', 1, childWorkflowId, request.agentName]),
    ),
  };
  const limits = options?.rootAuthority;
  if (limits === undefined) return { status: 'prepared', reserved: false, ...named };
  const delegated = { ...named, parentGrantId: grantOf(request.tree, request.parentRunId) };
  if (request.level >= limits.levels) {
    return {
      status: 'rejected',
      code: 'depth-exhausted',
      reason: `grant ${grantOf(request.tree, request.parentRunId)} authorizes no further delegation`,
    };
  }
  const ledger = options?.ledger;
  if (!budgeted(limits) || ledger === undefined) {
    return { status: 'prepared', reserved: false, ...delegated };
  }
  const { concurrentChildren, totalDescendants } = limits.budget ?? {};
  const exhausted = await changeLedger(
    ledger,
    ledgerKey(request.scope, request.tree),
    (reservations): { answer: string | undefined; next?: Reservation[] } => {
      if (reservations.some((entry) => entry.child === childWorkflowId)) {
        return { answer: undefined };
      }
      const active = reservations.filter(
        (entry) => entry.parent === request.parentRunId && !entry.released,
      ).length;
      if (concurrentChildren !== undefined && active >= concurrentChildren) {
        return {
          answer: `grant ${grantOf(request.tree, request.parentRunId)} has no concurrentChildren budget left`,
        };
      }
      for (const ancestor of request.ancestors) {
        const below = reservations.filter((entry) => entry.ancestors.includes(ancestor)).length;
        if (totalDescendants !== undefined && below >= totalDescendants) {
          return {
            answer: `grant ${grantOf(request.tree, ancestor)} has no totalDescendants budget left`,
          };
        }
      }
      return {
        answer: undefined,
        next: [
          ...reservations,
          {
            child: childWorkflowId,
            parent: request.parentRunId,
            ancestors: [...request.ancestors],
            released: false,
          },
        ],
      };
    },
  );
  return exhausted === undefined
    ? { status: 'prepared', reserved: true, ...delegated }
    : { status: 'rejected', code: 'budget-exhausted', reason: exhausted };
}

/**
 * A child's Workflow ID: `bureau-` and a digest of the parent's Run, the step and the dispatch's
 * ordinal in it, which fits the driver's run IDs and starts with no context's Workflow ID.
 */
function childWorkflowIdOf(request: ChildPreparationRequest): string {
  return `bureau-${sha256HexSync(
    canonicalJson([
      'bureau-temporal/child-workflow',
      1,
      request.scope,
      request.parentRunId,
      request.step,
      request.ordinal,
    ]),
  )}`;
}

/**
 * Gives back a child's `concurrentChildren` slot. Its `totalDescendants` count stays, as Weft never
 * releases it. Releasing a slot already given back, or never held, writes nothing.
 */
export async function releaseChildAgent(
  request: ChildReleaseRequest,
  ledger: TemporalDelegationLedger | undefined,
): Promise<void> {
  if (ledger === undefined) return;
  await changeLedger(ledger, ledgerKey(request.scope, request.tree), (reservations) => {
    const held = reservations.find(
      (entry) => entry.child === request.childWorkflowId && !entry.released,
    );
    if (held === undefined) return { answer: undefined };
    return {
      answer: undefined,
      next: reservations.map((entry) => (entry === held ? { ...entry, released: true } : entry)),
    };
  });
}
