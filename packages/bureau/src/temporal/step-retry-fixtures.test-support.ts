/**
 * What the step-retry scenario and its crashing Worker share: a saved-result store and an effect
 * journal kept in files outside every Worker process, and the agents whose steps the scenario runs.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import {
  createTemporalSessionActivities,
  type TemporalSessionActivityOptions,
} from '@lostgradient/bureau/temporal';
import { Context } from '@temporalio/activity';
import { createTool, createToolbox, createToolResultCache, type ToolResultCache } from 'armorer';
import { z } from 'zod';

import type { SessionActivities } from './contract';

/** The id of the charge whose saved result the crashing Worker dies after writing. */
export const CRASH_AFTER_SAVE = 'crash-after-save';
/** The ids of the effects the crashing Worker dies after, before their tools return. */
const CRASH_AFTER_EFFECT = new Set(['crash-after-notify', 'crash-mid-tool', 'crash-storeless']);

/** The agent whose first attempt the crashing Worker runs with no saved-result store. */
export const STORELESS_CRASH_AGENT = 'storeless-crash';

/** The definition every scenario agent is admitted with. */
export const retryDefinition = { revision: 'retry-r1', maximumSteps: 2 } as const;

/** What one session step asks for: each call's tool and its `id` argument. */
type Plan = (attempt: number) => readonly (readonly ['charge' | 'notify', string])[];

const plans: ReadonlyMap<string, Plan> = new Map<string, Plan>([
  [
    'steady',
    () => [
      ['charge', 'steady-charge'],
      ['notify', 'steady-note'],
    ],
  ],
  ['saved-crash', () => [['charge', CRASH_AFTER_SAVE]]],
  ['unsafe-crash', () => [['notify', 'crash-after-notify']]],
  ['mid-tool-crash', () => [['charge', 'crash-mid-tool']]],
  [STORELESS_CRASH_AGENT, () => [['notify', 'crash-storeless']]],
  ['drifting', (attempt) => [['charge', attempt === 1 ? 'drift-first' : 'drift-later']]],
  ['shared', () => [['charge', 'shared-charge']]],
  ['unrecordable', () => [['charge', 'never-charged']]],
  ['flaky', () => []],
  ['goal', () => []],
]);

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
  /** Refuses to record the call lists whose keys it names. */
  readonly refuseCallList?: (key: string) => boolean;
  readonly resolveValidator?: TemporalSessionActivityOptions['resolveValidator'];
  /** Runs the named agents' steps as a Worker given no saved-result store does. */
  readonly withoutStoreFor?: (agentName: string) => boolean;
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
    bureauValidateGoalAttempt: (request) => guarded.bureauValidateGoalAttempt(request),
  };
}

function activitiesOver(options: RetryActivityOptions, withStore: boolean): SessionActivities {
  const { journalPath, store, park, refuseCallList } = options;
  const savedResults: ToolResultCache = {
    ...store,
    async claimStarted(key, execution, ttl) {
      if (refuseCallList?.(key) === true) throw new Error('The saved-result store is unavailable.');
      return store.claimStarted(key, execution, ttl);
    },
    async completeStarted(key, attemptId, result, ttl, observedAt) {
      const completed = await store.completeStarted(key, attemptId, result, ttl, observedAt);
      if (completed && key.includes(CRASH_AFTER_SAVE)) await park?.();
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
    ...(options.resolveValidator === undefined
      ? {}
      : { resolveValidator: options.resolveValidator }),
    resolveAgent(request) {
      const plan = plans.get(request.agentName);
      if (plan === undefined || request.revision !== retryDefinition.revision) return undefined;
      const calls = plan(Context.current().info.attempt);
      return {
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
        generate: async ({ step }) =>
          step === 0 && calls.length > 0
            ? {
                content: '',
                toolCalls: calls.map(([name, id]) => ({ name, arguments: { id } })),
              }
            : { content: `Finished ${request.agentName}.`, toolCalls: [] },
      };
    },
  });
}
