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
import type { z } from 'zod';

import type { AssetService } from '../assets/types';
import { canonicalJson } from '../canonical-json';
import { CHILD_RUN_TOOL_SHAPES, dispatchRefusal, withDispatchAssets } from '../child-run-tools';
import { BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION } from '../plugins/bureau-plugin';
import { pluginTool } from '../plugins/plugin-tools';
import type {
  ChildAuditRequest,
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
  /** Limits concurrent children and total descendants across the delegation tree. */
  readonly budget?: {
    /** Children of one Run that may hold a slot at once (`budget-exhausted` beyond it). */
    readonly concurrentChildren?: number | undefined;
    /** Children ever started under one Run, at any depth below it (`budget-exhausted` beyond it). */
    readonly totalDescendants?: number | undefined;
  };
}

/**
 * One of Weft's child audit entries (`child.started`, `child.<status>`), as a Bureau audit trail's
 * `record` takes it: the child's run ID, the entry's type, Weft's detail, the principal Weft names,
 * and the key a trail writes it once under.
 */
export interface TemporalChildAuditEntry {
  /** The child's Run identifier. */
  readonly runId: string;
  /** The child lifecycle event type. */
  readonly type: string;
  /** Event-specific audit detail. */
  readonly detail: unknown;
  /** The principal associated with the event, when named. */
  readonly principal?: string;
  /** The key used to record a retried event once. */
  readonly dedupeKey: string;
}

/** A Worker's child agents (COR-3187). */
export interface TemporalChildAgentOptions {
  /**
   * Writes Weft's `child.started` and `child.<status>` audit entries to the audit trail of the
   * Bureau whose Runs this Worker runs, as Weft's Bureau writes them to its own: the host supplies
   * it, over the trail its `bureau.audit` reads, such as that Bureau's
   * `internals.auditTrail.record`. Each entry carries a `dedupeKey`, so a write retried or replayed
   * records once. Required, as a Weft child always writes them.
   */
  readonly audit: (entry: TemporalChildAuditEntry) => Promise<void>;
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
  const counts = [
    limits?.levels,
    limits?.budget?.concurrentChildren,
    limits?.budget?.totalDescendants,
  ];
  if (counts.some((count) => count !== undefined && !(Number.isInteger(count) && count >= 0))) {
    throw new TypeError('Delegation levels and budgets must be whole numbers of at least zero.');
  }
  if (limits !== undefined && budgeted(limits) && options.ledger === undefined) {
    throw new TypeError('A delegation budget needs a ledger that every Worker reaches.');
  }
  // Weft writes a child's audit entries whatever else is configured, so a Worker that could start
  // a child and write none of them is refused when it is composed.
  if (typeof (options as Partial<TemporalChildAgentOptions>).audit !== 'function') {
    throw new TypeError("Child agents need an audit writer for Weft's child entries.");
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
}): {
  readonly tools: readonly Tool[];
  readonly deferred: () => readonly DeferredChildCall[];
  /**
   * Answers a call to the tool `toolId` with `input` again, as its tool answers it, and leaves its
   * call for the Workflow under `callId`: a child-run call runs nothing, so answering it again is
   * how a settlement attempt after one that may have run it answers the same call (COR-3187
   * correction 1). `undefined` for any other tool.
   */
  readonly rerun: (toolId: string, input: unknown, callId: string) => Promise<unknown> | undefined;
} {
  const deferred = new Map<string, ChildCallRequest>();
  const defer = (callId: unknown, request: ChildCallRequest) => {
    if (typeof callId !== 'string' || callId === '') {
      throw new Error('A child-run call carries no call ID, so its Workflow cannot answer it.');
    }
    deferred.set(callId, request);
    return PENDING;
  };
  type Shapes = typeof CHILD_RUN_TOOL_SHAPES;
  type Input<Kind extends keyof Shapes> = z.infer<Shapes[Kind]['input']>;
  const answers = {
    dispatch: async (input: Input<'dispatch'>, callId: unknown) => {
      if (!options.allowed.includes(input.agent)) return dispatchRefusal(input.agent);
      const prepared = await withDispatchAssets(input.input as AgentInput, input.assets, {
        service: options.assets,
        owner: async () => options.principal,
      });
      if (!('input' in prepared)) return prepared;
      if (!isSeed(prepared.input)) {
        throw new TypeError('A child input must be a message, content parts or a conversation.');
      }
      return defer(callId, {
        kind: 'dispatch',
        agent: input.agent,
        input: prepared.input,
        parentCancellation: input.parentCancellation ?? 'cascade',
      });
    },
    list: async (_input: Input<'list'>, callId: unknown) => defer(callId, { kind: 'list' }),
    get: async (input: Input<'get'>, callId: unknown) =>
      defer(callId, { kind: 'get', childRunId: input.childRunId }),
    wait: async (input: Input<'wait'>, callId: unknown) =>
      defer(callId, { kind: 'wait', childRunId: input.childRunId }),
    cancel: async (input: Input<'cancel'>, callId: unknown) =>
      defer(callId, { kind: 'cancel', childRunId: input.childRunId }),
  };
  const callIdOf = (context: ToolContext | undefined) => context?.meta?.callId;
  const tools = [
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.dispatch,
      execute: (input, context) => answers.dispatch(input, callIdOf(context)),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.list,
      execute: (input, context) => answers.list(input, callIdOf(context)),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.get,
      execute: (input, context) => answers.get(input, callIdOf(context)),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.wait,
      execute: (input, context) => answers.wait(input, callIdOf(context)),
    }),
    createTool({
      ...CHILD_RUN_TOOL_SHAPES.cancel,
      execute: (input, context) => answers.cancel(input, callIdOf(context)),
    }),
  ].map((tool) => pluginTool(tool, BUREAU_PLUGIN_NAME, BUREAU_PLUGIN_VERSION));
  const kinds = ['dispatch', 'list', 'get', 'wait', 'cancel'] as const;
  return {
    tools,
    deferred: () => [...deferred].map(([callId, request]) => ({ callId, request })),
    rerun: (toolId, input, callId) => {
      const index = tools.findIndex((tool) => tool.id === toolId);
      const kind = kinds[index];
      if (kind === undefined) return undefined;
      const parsed = CHILD_RUN_TOOL_SHAPES[kind].input.parse(input);
      return (answers[kind] as (input: unknown, callId: unknown) => Promise<unknown>)(
        parsed,
        callId,
      );
    },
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
 * retry answers the slot the child already holds. A refusal writes nothing of its own, and gives
 * back a slot an earlier attempt for the same child reserved before its result was lost
 * (correction 1): a refused child never starts, so its slot is released, as Weft releases one whose
 * start failed, and its `totalDescendants` count stays, as Weft's does.
 */
export async function prepareChildAgent(
  request: ChildPreparationRequest,
  options: TemporalChildAgentOptions | undefined,
  signal: AbortSignal,
): Promise<ChildPreparation> {
  const childWorkflowId = childWorkflowIdOf(request);
  const refuse = async (
    code: Extract<ChildPreparation, { status: 'rejected' }>['code'],
    reason: string,
  ): Promise<ChildPreparation> => {
    const ledger = options?.ledger;
    if (ledger !== undefined) {
      await releaseChildAgent({ ...request, childWorkflowId }, ledger);
    }
    return { status: 'rejected', code, reason };
  };
  const definition = await options?.resolveAgent(
    { scope: request.scope, principal: request.principal, agentName: request.agentName },
    signal,
  );
  if (definition === undefined) {
    return refuse('unknown-agent', `Unknown agent "${request.agentName}"`);
  }
  const named = {
    definition,
    childWorkflowId,
    digest: sha256HexSync(
      canonicalJson(['bureau-temporal/child', 1, childWorkflowId, request.agentName]),
    ),
  };
  const ledger = options?.ledger;
  // A Worker that applies no budget still answers a slot an earlier attempt for the same child
  // reserved before its result was lost, so the Run's release gives it back (correction 2).
  const holds = async (): Promise<boolean> => {
    if (ledger === undefined) return false;
    const reservations = decodeLedger(await ledger.get(ledgerKey(request.scope, request.tree)));
    return reservations.some((entry) => entry.child === childWorkflowId && !entry.released);
  };
  const limits = options?.rootAuthority;
  if (limits === undefined) return { status: 'prepared', reserved: await holds(), ...named };
  const delegated = { ...named, parentGrantId: grantOf(request.tree, request.parentRunId) };
  if (request.level >= limits.levels) {
    return refuse(
      'depth-exhausted',
      `grant ${grantOf(request.tree, request.parentRunId)} authorizes no further delegation`,
    );
  }
  if (!budgeted(limits) || ledger === undefined) {
    return { status: 'prepared', reserved: await holds(), ...delegated };
  }
  const { concurrentChildren, totalDescendants } = limits.budget ?? {};
  const exhausted = await changeLedger(
    ledger,
    ledgerKey(request.scope, request.tree),
    (reservations): { answer: string | undefined; next?: Reservation[] } => {
      const existing = reservations.find((entry) => entry.child === childWorkflowId);
      if (existing !== undefined && !existing.released) return { answer: undefined };
      const active = reservations.filter(
        (entry) => entry.parent === request.parentRunId && !entry.released,
      ).length;
      if (concurrentChildren !== undefined && active >= concurrentChildren) {
        return {
          answer: `grant ${grantOf(request.tree, request.parentRunId)} has no concurrentChildren budget left`,
        };
      }
      // An earlier attempt's refusal gave this child's slot back: it takes one again, and its
      // `totalDescendants` count, which a release never gives back, is already there.
      if (existing !== undefined) {
        return {
          answer: undefined,
          next: reservations.map((entry) =>
            entry === existing ? { ...entry, released: false } : entry,
          ),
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
 * Writes one of Weft's child audit entries (correction 1) with the host's writer, as Weft's topology
 * writes it (`child-topology.ts` `audit`): about the child's run, with Weft's detail, the record's
 * principal on `child.started` only, and Weft's key, `<type>:<child run ID>`, which names the
 * child's Workflow, so a retried or replayed write records once.
 */
export async function recordChildAudit(
  request: ChildAuditRequest,
  write: TemporalChildAgentOptions['audit'] | undefined,
): Promise<void> {
  if (write === undefined) {
    // `checkChildAgentOptions` refuses child agents without a writer: this Worker has none.
    throw ApplicationFailure.retryable(
      'This Worker has no audit writer for the child entry.',
      'BUREAU_CHILD_AUDIT_UNAVAILABLE',
    );
  }
  const { record } = request;
  const type = request.event === 'started' ? 'child.started' : `child.${record.status}`;
  const detail = Object.fromEntries(
    Object.entries({
      parentRunId: record.parentRunId,
      childRunId: record.childRunId,
      parentAgentName: record.parentAgentName,
      childAgentName: record.childAgentName,
      status: record.status,
      revision: record.revision,
      workflow: record.workflow,
      grantId: record.grantId,
      outcome: record.outcome,
    }).filter(([, value]) => value !== undefined),
  );
  await write({
    runId: record.childRunId,
    type,
    detail,
    ...(request.event === 'started' && record.principal !== undefined
      ? { principal: record.principal }
      : {}),
    dedupeKey: `${type}:${record.childRunId}`,
  });
}

/**
 * A child's Workflow ID: `bureau-` and a digest of the parent's Run, the step and the dispatch
 * call's place among the step's tool calls, which fits the driver's run IDs and starts with no
 * context's Workflow ID.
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
 * releases it. Releasing a slot already given back, or never held, writes nothing. The Workflow
 * asks only for a child a ledger reserved, so a Worker without a ledger fails the release as
 * retryable, for a Worker with one to take (correction 1), and never drops the slot.
 */
export async function releaseChildAgent(
  request: ChildReleaseRequest,
  ledger: TemporalDelegationLedger | undefined,
): Promise<void> {
  if (ledger === undefined) {
    throw ApplicationFailure.retryable(
      'This Worker has no delegation ledger to give the child its slot back in.',
      'BUREAU_DELEGATION_LEDGER_MISSING',
    );
  }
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
