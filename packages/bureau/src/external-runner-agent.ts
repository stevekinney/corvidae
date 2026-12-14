/**
 * An agent whose turns come from a runner Bureau does not drive (COR-3134): how Bureau recognizes
 * one in its catalog, and the one record it keeps for it, the runner's resume state. Bureau reads
 * the agent through the symbol Operative names and imports no runner package.
 *
 * @module external-runner-agent
 */
import {
  OPERATIVE_EXTERNAL_RUNNER,
  type ExternalRunner,
  type JSONValue,
} from '@lostgradient/operative';
import type { TaskRecord, TaskRegistry } from './task-registry';

/**
 * The session metadata key of the runner's resume state, `{ runner: <runner name>, state: <JSON> }`.
 * It is written when a turn ends, however it ends, and a later turn is handed `state` only when the
 * runner it names is the runner that runs it.
 */
export const RUNNER_STATE_METADATA_KEY = 'bureau:runnerState';

/** The runner `agent` carries under Operative's symbol, or `undefined` for any other agent. */
export function externalRunnerOf(agent: object | undefined): ExternalRunner | undefined {
  if (agent === undefined) return undefined;
  const runner: unknown = Reflect.get(agent, OPERATIVE_EXTERNAL_RUNNER);
  if (typeof runner !== 'object' || runner === null) return undefined;
  const candidate = runner as Partial<ExternalRunner>;
  return typeof candidate.name === 'string' && typeof candidate.runTurn === 'function'
    ? (runner as ExternalRunner)
    : undefined;
}

/**
 * Whether a run is the turn of an external agent: its task record says so, whether or not that
 * agent is registered now. Where the record is missing, because task retention removed it or the
 * run is still being started, the agent the catalog holds for the session decides. A record that
 * exists without the field, as one written before it was kept, reads as not external.
 */
export function isExternalRun(
  record: Pick<TaskRecord, 'external'> | undefined,
  agent: object | undefined,
): boolean {
  return (
    record?.external === true || (record === undefined && externalRunnerOf(agent) !== undefined)
  );
}

/** What {@link isExternalSession} reads: the task registry and the agent catalog of one Bureau. */
interface ExternalSessionReaders {
  readonly tasks: Pick<TaskRegistry, 'record'>;
  readonly agentCatalog: { find(name: string): object | undefined };
}

/** Whether the last run of `session` is the turn of an external agent (see {@link isExternalRun}). */
export async function isExternalSession(
  readers: ExternalSessionReaders,
  session: { readonly agentName: string; readonly metadata: Readonly<Record<string, unknown>> },
): Promise<boolean> {
  const lastRunId = session.metadata['lastRunId'];
  const record = typeof lastRunId === 'string' ? await readers.tasks.record(lastRunId) : undefined;
  return isExternalRun(record, readers.agentCatalog.find(session.agentName));
}

const turnSlotsByBureau = new WeakMap<object, Map<string, string>>();

/**
 * The contexts of external agents that have a turn in this process, by context, to the run that
 * holds each: the one-live-turn fence, and what says a context is live while its run has no task
 * record yet. `bureau` is any object one Bureau holds a single instance of, such as its task
 * registry, so two Bureaus in a process keep separate slots.
 */
export function externalTurnSlotsOf(bureau: object): Map<string, string> {
  let slots = turnSlotsByBureau.get(bureau);
  if (slots === undefined) {
    slots = new Map();
    turnSlotsByBureau.set(bureau, slots);
  }
  return slots;
}

/**
 * The state `metadata` holds for `runner`, or `undefined` when it holds none or holds it for another
 * runner.
 */
export function savedRunnerState(
  metadata: Readonly<Record<string, unknown>> | undefined,
  runner: ExternalRunner,
): JSONValue | undefined {
  const saved = metadata?.[RUNNER_STATE_METADATA_KEY];
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return undefined;
  const record = saved as { runner?: unknown; state?: unknown };
  return record.runner === runner.name ? (record.state as JSONValue | undefined) : undefined;
}

/**
 * The metadata a turn that ended leaves: its last state, or nothing when the agent is no external
 * one or no state ever came.
 */
export function runnerStateMetadata(
  runner: ExternalRunner | undefined,
  state: JSONValue | undefined,
): Record<string, JSONValue> {
  if (runner === undefined || state === undefined) return {};
  return { [RUNNER_STATE_METADATA_KEY]: { runner: runner.name, state } };
}
