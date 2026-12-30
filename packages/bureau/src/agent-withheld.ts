/**
 * COR-3235 — the one question every lookup of an agent by name asks before it answers: is this
 * agent withheld from whoever is asking? An agent that runs on a model withheld from a person is,
 * to that person, not found. The name is never changed: the lookup is what differs.
 */

import type { HiddenModel } from './agent-models.ts';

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
