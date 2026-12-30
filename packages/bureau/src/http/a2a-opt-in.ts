/**
 * Which agents answer over A2A, once the `a2a.agents` setting is taken into account (COR-2019).
 *
 * An agent opts in by its own definition: a persisted agent's file says `a2a: true`, and a
 * code-defined agent is named in `createBureauHandler`'s `a2aAgents`. The `a2a.agents` setting is a
 * record of agent names to booleans that overrides that definition for the agents it names, so a
 * person can share or withdraw any agent from Settings, a code-defined one included. An agent the
 * record leaves out follows its own definition, exactly as it did before the setting existed. A
 * Codex agent is never shared: the setting refuses it, and a stored entry for one is not served.
 *
 * The setting is `live`: the record is read again on every change, so an agent shared or
 * withdrawn is served or refused on the next request without a restart. The overrides are held in
 * memory and refreshed from `bureau.settings.subscribe`, because the opt-in is asked for
 * synchronously; {@link A2AOptInOverrides.ready} settles once the first read has, and the A2A
 * mount waits on it, so a request that arrives right after a start never sees the definitions
 * alone.
 *
 * @module a2a-opt-in
 */

import type { AgentDefinitions, BureauAgentCatalog } from '../agent-catalog.ts';
import type { AgentListing } from '../agent-file-catalog.ts';
import type { SettingsValues } from '../settings/settings-schema.ts';
import type { SettingsFailure } from '../settings/settings-validation.ts';
import type { BureauSettings } from '../settings/types.ts';

/** The record the `a2a.agents` setting holds, as the overrides read it. */
export type A2AOptInOverrides = {
  /**
   * What the setting says about `agentName`: `true` shares it, `false` withdraws it, and
   * `undefined` leaves it to its own definition.
   */
  readonly of: (agentName: string) => boolean | undefined;
  /** Settles once the stored record has been read. Never rejects. */
  readonly ready: Promise<void>;
};

const held = new WeakMap<object, A2AOptInOverrides>();

function recordOf(value: unknown): ReadonlyMap<string, boolean> {
  const record = new Map<string, boolean>();
  if (typeof value !== 'object' || value === null) return record;
  for (const [name, shared] of Object.entries(value)) {
    if (typeof shared === 'boolean') record.set(name, shared);
  }
  return record;
}

/**
 * The overrides of `settings`, read and followed once per settings object, however many parts of
 * the handler ask. A Bureau without readable settings has none, so every agent follows its own
 * definition.
 */
export function a2aOptInOverridesOf(
  settings: Pick<BureauSettings, 'get' | 'subscribe'> | undefined,
): A2AOptInOverrides {
  if (settings === undefined) return { of: () => undefined, ready: Promise.resolve() };
  const existing = held.get(settings);
  if (existing !== undefined) return existing;
  let current: ReadonlyMap<string, boolean> = new Map();
  // A read that finishes after a later one began is stale, so only the newest read is kept.
  let newest = 0;
  const read = async (): Promise<void> => {
    newest += 1;
    const mine = newest;
    const snapshot = await settings.get();
    if (mine === newest) current = recordOf(snapshot.values['a2a.agents']);
  };
  settings.subscribe((change) => {
    if (change.keys.includes('a2a.agents')) void read().catch(() => undefined);
  });
  const overrides: A2AOptInOverrides = {
    of: (agentName) => current.get(agentName),
    ready: read().catch(() => undefined),
  };
  held.set(settings, overrides);
  return overrides;
}

/** The parts of an agent's listing its opt-in is read from. */
type SharableListing = Pick<AgentListing, 'id' | 'source' | 'a2a' | 'runtime'>;

/**
 * Whether the agent of `listing` answers over A2A: the setting's word for it, else its own
 * definition's, which for a code-defined agent is the host's `a2aAgents`. A Codex agent never does,
 * whatever either says.
 */
export function isOptedIntoA2A(
  overrides: Pick<A2AOptInOverrides, 'of'>,
  listing: SharableListing,
  a2aAgents: readonly string[],
): boolean {
  if (listing.runtime === 'codex') return false;
  return (
    overrides.of(listing.id) ??
    (listing.source === 'code' ? a2aAgents.includes(listing.id) : listing.a2a)
  );
}

/** Whether A2A serves an agent named `agentName`, among `listings`. */
export function servesOverA2A(
  overrides: Pick<A2AOptInOverrides, 'of'>,
  agentName: string,
  listings: readonly SharableListing[],
  a2aAgents: readonly string[],
): boolean {
  const named = listings.filter((listing) => listing.id === agentName);
  if (named.length === 0) return overrides.of(agentName) ?? a2aAgents.includes(agentName);
  return named.some((listing) => isOptedIntoA2A(overrides, listing, a2aAgents));
}

/** What {@link isWithdrawnFromA2A} reads of a Bureau. */
export interface A2ASharingSource {
  /** Its settings, for the `a2a.agents` record. */
  readonly settings: Pick<BureauSettings, 'get'>;
  /** Its agents, for each one's definition. */
  readonly agents: Pick<BureauAgentCatalog<AgentDefinitions>, 'list' | 'detail'>;
}

/**
 * Whether `agentName` has stopped answering over A2A for good: it was deleted, it runs on Codex, or
 * the setting or its own definition withdraws it. An agent that only cannot run at the moment (it
 * is disabled, or its file does not check) keeps its opt-in. The setting is read each
 * time, so a change counts as soon as it is saved.
 */
export async function isWithdrawnFromA2A(
  source: A2ASharingSource,
  agentName: string,
  a2aAgents: readonly string[] = [],
): Promise<boolean> {
  const named = source.agents.list().filter((listing) => listing.id === agentName);
  const listing = named.find((candidate) => candidate.source === 'code') ?? named[0];
  if (listing === undefined) return true;
  const { values } = await source.settings.get();
  const record = recordOf(values['a2a.agents']);
  if (listing.state === 'ready' || listing.source === 'code' || record.has(agentName)) {
    return !isOptedIntoA2A({ of: (name) => record.get(name) }, listing, a2aAgents);
  }
  const detail = await source.agents.detail(agentName);
  return detail?.definition?.a2a === false || detail?.definition?.codex !== undefined;
}

/** Why a setting that shares a Codex agent is refused. */
const CODEX_AGENT_NOT_SHARED = "Codex agents can't answer remote calls.";

/**
 * The check `a2a.agents` gets at write: it shares no Codex agent it did not share already. One that
 * is stored stays, so it holds up no other change, and it is not served.
 */
export function sharedAgentFailures(
  values: SettingsValues,
  current: SettingsValues,
  listings: readonly SharableListing[],
): SettingsFailure[] {
  const stored = recordOf(current['a2a.agents']);
  const refused = [...recordOf(values['a2a.agents'])].some(
    ([name, shared]) =>
      shared &&
      stored.get(name) !== true &&
      listings.some((listing) => listing.id === name && listing.runtime === 'codex'),
  );
  return refused ? [{ keys: ['a2a.agents'], message: CODEX_AGENT_NOT_SHARED }] : [];
}
