/**
 * How a run began, when a person did not begin it. The fact is written with the run's own record and
 * read from there: a goal, a schedule and a workflow keep it and pass it to the runs they start,
 * which have no request behind them.
 *
 * @module run-starter
 */
import type { Principal } from '@lostgradient/backchannel';

import { API_KEY_OWNER_PREFIX } from './owner-of-record';

/**
 * How a run began, when it was not a person: `api-key` for a caller that presented an API key, and
 * `a2a` for an A2A caller on a host where no key is needed, which acts as the host's owner. A run
 * that a goal, a schedule or a workflow started has the value of whoever created that, and one that
 * a hook starts has the value of the run its event is about. Where that is a person's, a run set off
 * by hand (a schedule's run now, a retry of a workflow, a hook's delivery sent again) has the value
 * of whoever does it.
 */
export type RunStarter = 'api-key' | 'a2a';

/** Whether a stored value is a {@link RunStarter}. */
export function isRunStarter(value: unknown): value is RunStarter {
  return value === 'api-key' || value === 'a2a';
}

/** What a start by `principal` records: `api-key` for an API key, whoever its owner is. */
export function starterOf(principal: Pick<Principal, 'method'>): 'api-key' | undefined {
  return principal.method === 'api-key' ? 'api-key' : undefined;
}

/**
 * `Members` whose `Methods` must say how the work they start, or change for later, begins, in the
 * last argument each takes. A call that leaves `startedBy` out fails the type check, and
 * `undefined` says a person. Every door that acts for a caller reaches those methods through it.
 */
export type SaysHowRunsBegin<Members, Methods extends keyof Members> = Omit<Members, Methods> & {
  readonly [Name in Methods]: Members[Name] extends (...given: infer Given) => infer Answer
    ? Required<Given> extends [...infer Before, infer Last]
      ? (
          ...given: [
            ...Before,
            Omit<Last, 'startedBy'> & { readonly startedBy: RunStarter | undefined },
          ]
        ) => Answer
      : never
    : never;
};

/** `startedBy` as an object field, for a record that leaves it out when a person began the run. */
export function startedByField(startedBy: RunStarter | undefined): { startedBy?: RunStarter } {
  return startedBy === undefined ? {} : { startedBy };
}

/** How a recorded run began: what its record says, or `api-key` when only a key can own it. */
export function recordedStarter(
  stored: RunStarter | undefined,
  owner: string,
): RunStarter | undefined {
  return stored ?? (owner.startsWith(API_KEY_OWNER_PREFIX) ? 'api-key' : undefined);
}
