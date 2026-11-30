/**
 * Live fixture checks for a narrow design capture (COR-2910).
 *
 * A capture's browser case can pass its own registration and still be the wrong case for the host it
 * is pointed at: an agent that is code-defined where the case edits a file agent, a provider that is
 * connected where the case expects none. Playwright then waits out its hang guard on a state that
 * can never occur, once per theme and width. A witness may therefore declare the live state it needs,
 * and the runner observes that state on the owning host before launching a case. The report names
 * the check, the subject and the expected and observed states, which are fixed words and never a
 * configuration value, key or credential.
 */

import {
  type FixtureCheck,
  type FixtureWorld,
  FIXTURE_WORLD_OFFSETS,
} from '../../../scripts/chef/design-rows-resolved.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The checks two witnesses share count once, in the order first declared. */
export function distinctFixtureChecks(
  witnesses: readonly { readonly fixture?: FixtureCheck | undefined }[],
): FixtureCheck[] {
  const seen = new Map<string, FixtureCheck>();
  for (const { fixture } of witnesses) {
    if (fixture !== undefined) seen.set(JSON.stringify(fixture), fixture);
  }
  return [...seen.values()];
}

/** The path on the world's host that reports the state a check observes. */
export function fixturePath(check: FixtureCheck): string {
  return check.check === 'agent-definition-source' ? '/api/agents' : '/host/providers';
}

/**
 * The state a check observes in the JSON its path answered: an agent's source (`code` or `file`) or
 * a provider's connection (`connected` or `disconnected`), or `absent` when the host has no such
 * agent or provider, or `unreadable` when the answer is not the shape the host documents.
 */
export function observedFixtureState(check: FixtureCheck, body: unknown): string {
  if (check.check === 'agent-definition-source') {
    const agents = isRecord(body) ? body['agents'] : undefined;
    if (!Array.isArray(agents)) return 'unreadable';
    const agent = agents.find((entry) => isRecord(entry) && entry['id'] === check.subject);
    if (!isRecord(agent)) return 'absent';
    const source = agent['source'];
    return source === 'code' || source === 'file' ? source : 'unreadable';
  }
  const providers = isRecord(body) ? body['providers'] : undefined;
  if (!Array.isArray(providers)) return 'unreadable';
  const provider = providers.find((entry) => isRecord(entry) && entry['name'] === check.subject);
  if (!isRecord(provider)) return 'absent';
  return provider['connected'] === true ? 'connected' : 'disconnected';
}

/** The named error for a check whose observed state is not the expected one, or `undefined`. */
export function fixtureMismatch(check: FixtureCheck, observed: string): string | undefined {
  if (observed === check.expected) return undefined;
  return `${check.check} for "${check.subject}" on the ${check.world} host expected ${check.expected} but observed ${observed}`;
}

/** The origin of a world's host, from the first port of the block the owning host holds. */
export function fixtureOrigin(world: FixtureWorld, firstPort: number): string {
  return `http://127.0.0.1:${String(firstPort + FIXTURE_WORLD_OFFSETS[world])}`;
}

/**
 * Observes every distinct declared check through `fetchJson` (the owning host's reader) and answers
 * the named errors, one per check that does not hold. A host that cannot be read is an error of the
 * check, not an exception, so the runner reports it by name.
 */
export async function failedFixtureChecks(
  checks: readonly FixtureCheck[],
  fetchJson: (world: FixtureWorld, path: string) => Promise<unknown>,
): Promise<string[]> {
  const failures: string[] = [];
  for (const check of checks) {
    let observed: string;
    try {
      observed = observedFixtureState(check, await fetchJson(check.world, fixturePath(check)));
    } catch {
      observed = 'unreachable';
    }
    const mismatch = fixtureMismatch(check, observed);
    if (mismatch !== undefined) failures.push(mismatch);
  }
  return failures;
}
