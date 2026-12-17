/**
 * COR-3186: `bureau.goals` on a Bureau whose execution engine runs its own goals.
 *
 * A goal ID is the caller's to choose, so no pattern tells an engine's goal from a Weft goal: each
 * call that names a goal asks the engine whether it holds it, as the caller may read it, and sends
 * the call to Weft otherwise. Every goal such a Bureau creates runs on the engine, which checks the
 * request against the Bureau's validator catalog first, as Weft does. `list` lists both, oldest
 * first. A goal on the engine has no audit history to page and takes no change to its record, so
 * `update`, `close` and `events` refuse it with `UNSUPPORTED_CAPABILITY`, and `recover` answers
 * what the engine already does on its own.
 */

import { BureauError } from './bureau-errors';
import type { BureauGoalRecoveryEntry, BureauGoals } from './goal-types';
import { isTerminalGoalStatus } from './goal-state';
import { ownerOrLocal } from './owner-of-record';
import type { AgentExecutionGoals } from './weft-execution-driver';

function unsupported(operation: string): never {
  throw new BureauError(
    `goals.${operation} is not available for a goal the execution engine runs.`,
    'UNSUPPORTED_CAPABILITY',
  );
}

export function routeEngineGoals<TName extends string>(
  weft: BureauGoals<TName>,
  engine: AgentExecutionGoals | undefined,
): BureauGoals<TName> {
  if (engine === undefined) return weft;
  const held = (goalRunId: string, principal: string | undefined) =>
    engine.holds(goalRunId, principal);

  async function recoveryOf(goalRunId: string, principal: string | undefined) {
    const goal = await engine?.get(goalRunId, { principal });
    const entry: BureauGoalRecoveryEntry = {
      goalRunId,
      outcome:
        goal === undefined
          ? 'not-found'
          : isTerminalGoalStatus(goal.status)
            ? 'already-terminal'
            : 'running',
    };
    return entry;
  }

  return {
    validators: () => weft.validators(),
    async create(requested) {
      // The caller owns the request, and it is read again after this call's first await.
      const request = structuredClone(requested);
      // A goal the engine already holds answers `existing` or `conflict` whatever the catalog
      // holds now, as Weft answers for a stored goal.
      const { goalRunId } = request;
      if (goalRunId !== undefined && (await held(goalRunId, ownerOrLocal(request.principal)))) {
        return engine.create(request);
      }
      // The Bureau's catalog names the validators a goal may pin, whichever engine runs it.
      const named = request.validator;
      const versions = weft
        .validators()
        .filter(({ name }) => name === named?.name)
        .map(({ version }) => version);
      if (versions.length === 0) {
        return {
          outcome: 'rejected',
          code: 'validator-missing',
          reason: `The validator "${named?.name}@${named?.version}" is not registered.`,
        };
      }
      if (!versions.includes(named.version)) {
        return {
          outcome: 'rejected',
          code: 'validator-version-mismatch',
          reason: `The validator "${named.name}" has no version "${named.version}".`,
          availableVersions: versions,
        };
      }
      return engine.create(request);
    },
    async get(goalRunId, query) {
      return (await engine.get(goalRunId, query)) ?? weft.get(goalRunId, query);
    },
    async list(options) {
      const [fromWeft, fromEngine] = await Promise.all([weft.list(options), engine.list(options)]);
      return [...fromWeft, ...fromEngine].toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.goalRunId.localeCompare(right.goalRunId),
      );
    },
    async active(goalRunId, query) {
      return (await held(goalRunId, query?.principal))
        ? engine.active(goalRunId, query)
        : weft.active(goalRunId, query);
    },
    async cancel(goalRunId, options) {
      return (await held(goalRunId, options?.principal))
        ? engine.cancel(goalRunId, options)
        : weft.cancel(goalRunId, options);
    },
    async update(goalRunId, request) {
      if (await held(goalRunId, request.principal)) unsupported('update');
      return weft.update(goalRunId, request);
    },
    async recover(goalRunId, query) {
      if (goalRunId !== undefined && (await held(goalRunId, query?.principal))) {
        return { goals: [await recoveryOf(goalRunId, query?.principal)], failures: [] };
      }
      return weft.recover(goalRunId, query);
    },
    async close(goalRunId, query) {
      if (await held(goalRunId, query?.principal)) unsupported('close');
      return weft.close(goalRunId, query);
    },
    async events(goalRunId, options) {
      if (await held(goalRunId, options?.principal)) unsupported('events');
      return weft.events(goalRunId, options);
    },
    // A subscription is answered at once, so it cannot ask the engine first; an engine's goal has
    // no history on Weft, so its subscription receives nothing.
    subscribeEvents: (goalRunId, listener, options) =>
      weft.subscribeEvents(goalRunId, listener, options),
  };
}
