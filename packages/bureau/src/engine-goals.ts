/**
 * COR-3186: `bureau.goals` on a Bureau whose execution engine runs its own goals.
 *
 * A goal ID is the caller's to choose, so no pattern tells an engine's goal from a Weft goal: each
 * call that names a goal asks the engine whether it holds it, as the caller may read it, and sends
 * the call to Weft otherwise. Every new goal such a Bureau creates runs on the engine, which checks
 * the request against the Bureau's validator catalog first, as Weft does; a goal ID Weft already
 * holds stays Weft's, and Weft answers its `create`. `list` lists both, oldest
 * first. A goal on the engine has no audit history to page and takes no change to its record, so
 * `update`, `close` and `events` refuse it with `UNSUPPORTED_CAPABILITY`, and `recover` answers
 * what the engine already does on its own.
 */

import { BureauError } from './bureau-errors';
import type {
  BureauGoalCreateOutcome,
  BureauGoalRecoveryEntry,
  BureauGoalRequest,
  BureauGoals,
} from './goal-types';
import { isJsonValue, isTerminalGoalStatus } from './goal-state';
import type { GoalValidatorCatalog } from './goal-validator-catalog';
import {
  describeConfigurationRefusal,
  parseValidatorConfiguration,
} from './goal-validator-configuration';
import { registerPluginGoalCreator } from './goals';
import type { AgentExecutionGoalCreateOptions, AgentExecutionGoals } from './weft-execution-driver';

interface EngineGoalRouting {
  /** The Bureau's validator catalog, which a goal on the engine is checked against, as on Weft. */
  readonly catalog: Pick<GoalValidatorCatalog, 'resolve'>;
  /** Creates a Weft goal for a plugin, for a plugin's goal whose ID Weft already holds. */
  readonly createForPlugin?: (
    request: BureauGoalRequest,
    plugin: string,
  ) => Promise<BureauGoalCreateOutcome>;
}

function unsupported(operation: string): never {
  throw new BureauError(
    `goals.${operation} is not available for a goal the execution engine runs.`,
    'UNSUPPORTED_CAPABILITY',
  );
}

export function routeEngineGoals<TName extends string>(
  weft: BureauGoals<TName>,
  selected: AgentExecutionGoals | undefined,
  routing: EngineGoalRouting,
): BureauGoals<TName> {
  if (selected === undefined) {
    if (routing.createForPlugin !== undefined) {
      registerPluginGoalCreator(weft, routing.createForPlugin);
    }
    return weft;
  }
  const engine = selected;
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

  /**
   * Creates a goal on the engine, for `source` when a plugin asks. A goal ID Weft or the engine
   * already holds answers as its holder answers a repeat, and starts nothing new.
   */
  async function create(
    requested: BureauGoalRequest<TName>,
    source?: string,
  ): Promise<BureauGoalCreateOutcome> {
    // The caller owns the request, and it is read again after this call's first await.
    const request = structuredClone(requested);
    const settled = settleValidator(request);
    const { goalRunId } = request;
    if (goalRunId !== undefined) {
      // A goal ID Weft holds stays Weft's, which answers the repeat or the conflict (COR-3186).
      if ((await weft.get(goalRunId)) !== undefined) {
        return source === undefined || routing.createForPlugin === undefined
          ? weft.create(request)
          : routing.createForPlugin(request, source);
      }
      // A goal the engine already holds, under any owner, answers `existing` or `conflict` whatever
      // the catalog holds now, as Weft answers for a stored goal: a configuration the catalog no
      // longer parses is compared as it was supplied, as Weft compares it.
      if (await held(goalRunId, undefined)) {
        if ('options' in settled) return engine.create(request, settled.options(source));
        const supplied: unknown = request.validator?.configuration;
        return engine.create(request, {
          ...(source === undefined ? {} : { source }),
          ...(isJsonValue(supplied) ? { validatorConfiguration: supplied } : {}),
        });
      }
    }
    if ('refusal' in settled) return settled.refusal;
    return engine.create(request, settled.options(source));
  }

  /**
   * What the Bureau's catalog says of the request's validator, as Weft's `create` reads it: the
   * refusal it earns, or the parsed configuration and the determinism the engine's goal keeps.
   */
  function settleValidator(request: BureauGoalRequest<TName>):
    | { readonly refusal: BureauGoalCreateOutcome }
    | {
        readonly options: (source: string | undefined) => AgentExecutionGoalCreateOptions;
      } {
    const named = request.validator;
    const resolution = routing.catalog.resolve({ name: named?.name, version: named?.version });
    if (!resolution.ok) {
      return {
        refusal:
          resolution.reason === 'missing'
            ? {
                outcome: 'rejected',
                code: 'validator-missing',
                reason: `The validator "${named?.name}@${named?.version}" is not registered.`,
              }
            : {
                outcome: 'rejected',
                code: 'validator-version-mismatch',
                reason: `The validator "${named.name}" has no version "${named.version}".`,
                availableVersions: resolution.availableVersions,
              },
      };
    }
    const parse = parseValidatorConfiguration(resolution.entry.validator, named.configuration);
    if (!parse.ok) {
      return {
        refusal: {
          outcome: 'rejected',
          code: 'invalid-configuration',
          reason: describeConfigurationRefusal(named, parse.issues),
          issues: parse.issues,
        },
      };
    }
    const determinism = resolution.entry.descriptor.determinism ?? undefined;
    return {
      options: (source) => ({
        ...(source === undefined ? {} : { source }),
        ...(parse.value === undefined ? {} : { validatorConfiguration: parse.value }),
        ...(determinism === undefined ? {} : { validatorDeterminism: determinism }),
      }),
    };
  }

  const routed: BureauGoals<TName> = {
    validators: () => weft.validators(),
    create: (request) => create(request),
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
    subscribeEvents: (goalRunId, listener, subscribeOptions) =>
      weft.subscribeEvents(goalRunId, listener, subscribeOptions),
  };
  // A plugin's goal records its plugin on the engine as on Weft (COR-3186).
  registerPluginGoalCreator(routed, (request, plugin) =>
    create(request as BureauGoalRequest<TName>, plugin),
  );
  return routed;
}
