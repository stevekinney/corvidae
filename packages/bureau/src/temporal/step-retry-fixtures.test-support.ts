/**
 * What the step-retry scenario and its crashing Worker share: a saved-result store and an effect
 * journal kept in files outside every Worker process, and the agents whose steps the scenario runs.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createTemporalSessionActivities,
  type TemporalSessionActivityOptions,
} from '@lostgradient/bureau/temporal';
import {
  createGovernedMemory,
  createMemoryAuthority,
  createMemoryGovernanceLedger,
  createMemoryGovernancePolicy,
  createMemoryVectorStore,
  createWeftMemoryRecordStorage,
  type GovernedMemory,
} from '@lostgradient/memory';
import { createTestEmbedders } from '@lostgradient/memory/testing';
import type { InputDetector, ToolCallValidator } from '@lostgradient/operative';
import { NodeSQLiteStorage } from '@lostgradient/storage-node-sqlite';
import { Context } from '@temporalio/activity';
import { createTool, createToolbox, createToolResultCache, type ToolResultCache } from 'armorer';
import { z } from 'zod';

import type { SessionActivities } from './contract';

/** The id of the charge whose saved result the crashing Worker dies after writing. */
export const CRASH_AFTER_SAVE = 'crash-after-save';
/** The id of the charge the recall-taint agent makes after its flagged recall. */
export const TAINT_CHARGE = 'taint-charge';
/** The ids of the charges whose saved results the crashing Worker dies after writing. */
const CRASH_AFTER_SAVES = [CRASH_AFTER_SAVE, TAINT_CHARGE];
/** The ids of the effects the crashing Worker dies after, before their tools return. */
const CRASH_AFTER_EFFECT = new Set(['crash-after-notify', 'crash-mid-tool', 'crash-storeless']);

/** The agent whose first attempt the crashing Worker runs with no saved-result store. */
export const STORELESS_CRASH_AGENT = 'storeless-crash';

/**
 * The agent whose first step recalls a record the recall detector flags, then charges, and whose
 * second step calls a tool the validator its session taint turns on refuses.
 */
export const TAINT_CRASH_AGENT = 'taint-crash';

/** The agent whose steps' first attempts fail, retryably, to resolve its definition. */
export const UNRESOLVED_ONCE_AGENT = 'unresolved-once';
/** The id of the charge that agent makes once its definition resolves. */
export const RESOLVED_CHARGE = 'resolved-charge';

/** The definition every scenario agent is admitted with. */
export const retryDefinition = { revision: 'retry-r1', maximumSteps: 2 } as const;

/** A call a step asks for: its tool and its `id` argument. */
type Call = readonly ['charge' | 'notify', string];
/** What each session step asks for, by its position: a step past the last asks for nothing. */
type Plan = (attempt: number) => readonly (readonly Call[])[];

const plans: ReadonlyMap<string, Plan> = new Map<string, Plan>([
  [
    'steady',
    () => [
      [
        ['charge', 'steady-charge'],
        ['notify', 'steady-note'],
      ],
    ],
  ],
  ['saved-crash', () => [[['charge', CRASH_AFTER_SAVE]]]],
  ['unsafe-crash', () => [[['notify', 'crash-after-notify']]]],
  ['mid-tool-crash', () => [[['charge', 'crash-mid-tool']]]],
  [STORELESS_CRASH_AGENT, () => [[['notify', 'crash-storeless']]]],
  [TAINT_CRASH_AGENT, () => [[['charge', TAINT_CHARGE]], [['notify', 'taint-later']]]],
  ['drifting', (attempt) => [[['charge', attempt === 1 ? 'drift-first' : 'drift-later']]]],
  ['shared', () => [[['charge', 'shared-charge']]]],
  ['unrecordable', () => [[['charge', 'never-charged']]]],
  [UNRESOLVED_ONCE_AGENT, () => [[['charge', RESOLVED_CHARGE]]]],
  ['flaky', () => []],
  ['goal', () => []],
]);

/** The validator a tainted session turns on: it refuses every call. */
const quarantine: ToolCallValidator = {
  name: 'quarantine',
  action: 'block',
  validate: async () => ({ valid: false, category: 'fixture', confidence: 1 }),
};

/** The word that trips the recall detector. */
const TAINT_MARKER = 'cobalt-ledger';

/**
 * Governed memory over SQLite files in `directory`, which the scenario and every Worker process
 * reach: a record one process's recall quarantines is quarantined for the others. Its recall
 * detector flags every record that holds {@link TAINT_MARKER}, and `onFlag` hears of each.
 */
export function retryMemory(
  directory: string,
  onFlag: () => void = () => {},
): { readonly memory: GovernedMemory; readonly close: () => void } {
  const files = ['records', 'ledger', 'vectors'].map(
    (name) => new NodeSQLiteStorage(join(directory, `memory-${name}.sqlite`)),
  );
  const [records, ledger, vectors] = files as [
    NodeSQLiteStorage,
    NodeSQLiteStorage,
    NodeSQLiteStorage,
  ];
  const detector: InputDetector = {
    name: 'recall-probe',
    detect: async (content) => {
      if (!content.includes(TAINT_MARKER))
        return { triggered: false, confidence: 0, category: 'none' };
      onFlag();
      return { triggered: true, confidence: 0.95, category: 'probe' };
    },
  };
  const memory = createGovernedMemory({
    storage: createWeftMemoryRecordStorage(records),
    ledger: createMemoryGovernanceLedger(ledger),
    ...createTestEmbedders((texts) => texts.map(() => [1, 1]), 2),
    vectors: createMemoryVectorStore(vectors),
    policy: createMemoryGovernancePolicy({
      revision: 'governance:temporal-step-retry',
      recall: { contributedDetectors: [detector] },
    }),
  });
  return {
    memory,
    close: () => {
      for (const file of files) file[Symbol.dispose]();
    },
  };
}

/** Writes the record the recall-taint agent's first step recalls and the detector flags. */
export async function seedFlaggedRecall(
  memory: GovernedMemory,
  scope: string,
  owner: string,
): Promise<void> {
  await memory.init();
  await memory.write(
    createMemoryAuthority({
      principal: { kind: 'user', id: owner },
      tenantId: scope,
      ownerId: owner,
      purpose: 'test',
      capabilities: ['memory:write', 'memory:list', 'memory:get'],
      policyRevision: 'bureau:test',
      projection: 'bureau',
    }),
    `The ${TAINT_MARKER} route is open.`,
    { collection: TAINT_CRASH_AGENT, source: 'operator' },
  );
}

export function isRetryAgent(name: string): boolean {
  return plans.has(name);
}

/** A key-value store in one file, each operation a whole synchronous read and write. */
function fileValueStore(path: string) {
  const read = () =>
    new Map<string, string>(
      existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, 'utf8')) as object) : [],
    );
  const write = (entries: Map<string, string>) => {
    writeFileSync(`${path}.next`, JSON.stringify(Object.fromEntries(entries)), { flush: true });
    renameSync(`${path}.next`, path);
  };
  return {
    get: async (key: string) => read().get(key) ?? null,
    set: async (key: string, value: string) => {
      write(read().set(key, value));
    },
    delete: async (key: string) => {
      const entries = read();
      entries.delete(key);
      write(entries);
    },
    list: async (prefix: string) => [...read().keys()].filter((key) => key.startsWith(prefix)),
  };
}

/**
 * The saved-result store over a file both Worker processes reach. It compares and sets within one
 * process only, which is enough here: the crashed Worker is gone before its replacement starts.
 */
export function savedResultStore(path: string): ToolResultCache {
  return createToolResultCache({ store: fileValueStore(path) });
}

interface Effect {
  readonly tool: string;
  readonly id: string;
}

export function readEffects(path: string): Effect[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Effect[]) : [];
}

/** Records an effect in the journal and returns how many it holds. */
function recordEffect(path: string, effect: Effect): number {
  const effects = [...readEffects(path), effect];
  writeFileSync(path, JSON.stringify(effects), { flush: true });
  return effects.length;
}

export interface RetryActivityOptions {
  readonly journalPath: string;
  readonly store: ToolResultCache;
  /** Called where the crashing Worker dies: after a saved result, or after an effect. */
  readonly park?: () => Promise<void>;
  /** Refuses to record the step records (attempt, call list or taint) whose keys it names. */
  readonly refuseClaim?: (key: string) => boolean;
  readonly resolveValidator?: TemporalSessionActivityOptions['resolveValidator'];
  /** Runs the named agents' steps as a Worker given no saved-result store does. */
  readonly withoutStoreFor?: (agentName: string) => boolean;
  /** The governed memory every step recalls from. */
  readonly memory?: GovernedMemory;
}

/** The scenario's step Activities over the shared store and journal. */
export function retryActivities(options: RetryActivityOptions): SessionActivities {
  const { withoutStoreFor } = options;
  const guarded = activitiesOver(options, true);
  if (withoutStoreFor === undefined) return guarded;
  const unguarded = activitiesOver(options, false);
  const pick = (agentName: string) => (withoutStoreFor(agentName) ? unguarded : guarded);
  return {
    bureauAgentStep: (request) => pick(request.agentName).bureauAgentStep(request),
    bureauRetryingAgentStep: (request) => pick(request.agentName).bureauRetryingAgentStep(request),
    bureauContextAgentStep: (request) => pick(request.agentName).bureauContextAgentStep(request),
    bureauApprovalAgentStep: (request) => pick(request.agentName).bureauApprovalAgentStep(request),
    bureauDelegatingAgentStep: (request) =>
      pick(request.agentName).bureauDelegatingAgentStep(request),
    bureauSettleToolApproval: (request) =>
      pick(request.agentName).bureauSettleToolApproval(request),
    bureauSettleDelegatingToolApproval: (request) =>
      pick(request.agentName).bureauSettleDelegatingToolApproval(request),
    bureauSettleChildCalls: (request) => pick(request.agentName).bureauSettleChildCalls(request),
    bureauPrepareChildAgent: (request) => guarded.bureauPrepareChildAgent(request),
    bureauReleaseChildAgent: (request) => guarded.bureauReleaseChildAgent(request),
    bureauRecordChildAudit: (request) => guarded.bureauRecordChildAudit(request),
    bureauValidateGoalAttempt: (request) => guarded.bureauValidateGoalAttempt(request),
    bureauAdvanceGoal: (request) => guarded.bureauAdvanceGoal(request),
  };
}

function activitiesOver(options: RetryActivityOptions, withStore: boolean): SessionActivities {
  const { journalPath, store, park, refuseClaim } = options;
  const savedResults: ToolResultCache = {
    ...store,
    async claimStarted(key, execution, ttl) {
      if (refuseClaim?.(key) === true) throw new Error('The saved-result store is unavailable.');
      return store.claimStarted(key, execution, ttl);
    },
    async completeStarted(key, attemptId, result, ttl, observedAt) {
      const completed = await store.completeStarted(key, attemptId, result, ttl, observedAt);
      if (completed && CRASH_AFTER_SAVES.some((id) => key.includes(id))) await park?.();
      return completed;
    },
  };
  const effect = async (tool: string, id: string) => {
    const count = recordEffect(journalPath, { tool, id });
    if (CRASH_AFTER_EFFECT.has(id)) await park?.();
    return `${tool}:${id}:${count}`;
  };
  return createTemporalSessionActivities({
    ...(withStore ? { savedResults } : {}),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.resolveValidator === undefined
      ? {}
      : { resolveValidator: options.resolveValidator }),
    resolveAgent(request) {
      const plan = plans.get(request.agentName);
      if (plan === undefined || request.revision !== retryDefinition.revision) return undefined;
      const { attempt } = Context.current().info;
      if (request.agentName === UNRESOLVED_ONCE_AGENT && attempt === 1) {
        throw new Error('The agent definition store is unreachable.');
      }
      const steps = plan(attempt);
      return {
        ...(request.agentName === TAINT_CRASH_AGENT
          ? { guardrails: { taint: { escalatedToolValidators: [quarantine] } } }
          : {}),
        toolbox: createToolbox([
          createTool({
            name: 'charge',
            description: 'A repeat-safe effect: its `id` names the operation.',
            input: z.object({ id: z.string() }),
            idempotencyKey: (input) => (input as { id: string }).id,
            execute: async ({ id }) => effect('charge', id),
          }),
          createTool({
            name: 'notify',
            description: 'An effect that is not repeat-safe.',
            input: z.object({ id: z.string() }),
            execute: async ({ id }) => effect('notify', id),
          }),
        ]),
        generate: async ({ step }) => {
          const calls = steps[step] ?? [];
          return calls.length > 0
            ? {
                content: '',
                toolCalls: calls.map(([name, id]) => ({ name, arguments: { id } })),
              }
            : { content: `Finished ${request.agentName}.`, toolCalls: [] };
        },
      };
    },
  });
}
