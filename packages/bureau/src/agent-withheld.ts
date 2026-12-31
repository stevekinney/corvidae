/**
 * COR-3235 — the one question every lookup of an agent by name asks before it answers: is this
 * agent withheld from whoever is asking? An agent that runs on a model withheld from a person is,
 * to that person, not found. The name is never changed: the lookup is what differs.
 */

import { WORKER_REFUSES_WORK_MESSAGE, type WorkerFileAgents } from './agent-file-worker.ts';
import type { HiddenModel } from './agent-models.ts';
import { combineContributions, type Contribution } from './run-contributors.ts';

/** Whether `agentName` is not found for `owner`. */
export type IsAgentWithheld = (owner: string | undefined, agentName: string) => Promise<boolean>;

/**
 * Asks `hiddenModelsOfOwner` which models `owner` is refused, and the catalog which agents run on
 * them. A call that names no owner is the deployment's own and finds every agent; who the
 * anonymous local owner is in a home is the host's to say. `undefined` when nobody is refused a
 * model, so that a lookup then does not wait on the question.
 */
export function createIsAgentWithheld(
  hiddenModelsOfOwner: ((owner: string) => Promise<HiddenModel | undefined>) | undefined,
  withheld: (hides: HiddenModel) => ReadonlyMap<string, unknown>,
): IsAgentWithheld | undefined {
  if (hiddenModelsOfOwner === undefined) return undefined;
  return async (owner, agentName) => {
    if (owner === undefined) return false;
    const hides = await hiddenModelsOfOwner(owner);
    return hides !== undefined && withheld(hides).has(agentName);
  };
}

/** Why a start of `agentName` by `owner` is refused, when its Worker is the reason (COR-3670). */
export type WorkerRefusalOf = (
  owner: string | undefined,
  agentName: string,
) => Promise<string | undefined>;

/**
 * Asks what `owner` is refused as {@link createIsAgentWithheld} does, so that a refused start says
 * what their own listing says, and nothing about a Worker somebody else paired.
 */
export function createWorkerRefusalOf(
  hiddenModelsOfOwner: ((owner: string) => Promise<HiddenModel | undefined>) | undefined,
  workerRefusal: (agentName: string, hides: HiddenModel | undefined) => string | undefined,
): WorkerRefusalOf {
  return async (owner, agentName) =>
    workerRefusal(agentName, owner === undefined ? undefined : await hiddenModelsOfOwner?.(owner));
}

/** Why the Worker of `agentName` answers no run of `owner`'s that `shapedBy` name (COR-3670). */
export type WorkRefusalOf = (
  agentName: string,
  owner: string | undefined,
  shapedBy: () => Promise<Contribution>,
) => Promise<string | undefined>;

/**
 * Asks, before a start becomes a run, what the run's first step would be told. An agent on no Worker
 * is started without reading who shaped anything.
 */
export function createWorkRefusalOf(
  workers: Pick<WorkerFileAgents, 'answersFor'> | undefined,
  choiceOf: (agentName: string) => Parameters<WorkerFileAgents['answersFor']>[0] | undefined,
  /** The people the agent's definition as it is now names, who are in every run of it. */
  editorsOf: (agentName: string) => Promise<Contribution>,
): WorkRefusalOf {
  return async (agentName, owner, shapedBy) => {
    const choice = workers === undefined ? undefined : choiceOf(agentName);
    if (choice === undefined) return undefined;
    const people = combineContributions(await shapedBy(), await editorsOf(agentName));
    if (workers!.answersFor(choice, owner, people)) return undefined;
    return `Agent "${agentName}" is unavailable: ${WORKER_REFUSES_WORK_MESSAGE}`;
  };
}

/** What `plan` answers for `agentName`, or `undefined` when it is not found for `owner`. */
export async function planUnlessWithheld<Plan>(
  isAgentWithheld: IsAgentWithheld | undefined,
  owner: () => string | undefined | Promise<string | undefined>,
  agentName: string,
  plan: () => Plan,
): Promise<Awaited<Plan> | undefined> {
  if (isAgentWithheld !== undefined && (await isAgentWithheld(await owner(), agentName))) {
    return undefined;
  }
  return await plan();
}
