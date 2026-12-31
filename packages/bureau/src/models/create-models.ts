import {
  type BackendDescriptor,
  type DecisionModel,
  type GenerateFunction,
  type ModelCatalog,
  type SelectionPlan,
} from '@lostgradient/operative';

import type { AgentDefinitions } from '../agent-catalog';
import type { PluginModelContributions, PluginProviderContribution } from '../plugins/plugin-types';
import {
  createModelPolicyPlanner,
  type BureauModelPolicyOptions,
  type PlanSelectionRequest,
} from '../model-policy';
import type { SettingsValues } from '../settings/settings-schema';

/**
 * The `models` option of `createBureau`: which model rows the deployment offers, and how a row
 * becomes the `generate` an agent file runs with.
 */
export interface ModelsOptions {
  /**
   * The rows the deployment offers, or a factory that builds them once plugin setup has run, from
   * the providers the plugins contributed (COR-1884). Defaults to no rows: Bureau holds none of
   * its own, so a provider plugin contributes the rows of its models (COR-2151). Rows a host supplies here are stamped `source: 'operator-override'`, the same
   * stamp {@link Models.replace} gives, so a row's `source` says whether the host chose it. A
   * factory is called once, with nothing contributed when no plugin runs.
   */
  readonly catalog?: readonly BackendDescriptor[] | CatalogFactory;
  /**
   * Checks a plugin's providers against the plugin's own configuration once its `setup` has run,
   * because only then are the providers' rows known. It answers what is wrong, and the plugin is
   * `skipped` with a `configuration-invalid` problem for each answer, so none of its contributions
   * is registered and the host starts. It answers nothing when the configuration is fine. It is
   * called only for a plugin that contributes a provider (COR-1884).
   */
  readonly checkProviders?: ProviderChecker;
  /**
   * How a catalog row becomes the `generate` an agent file runs with. The host supplies it
   * because the host holds the credentials; Bureau passes the row (provider and model) a file's
   * `model: <provider>/<model>` resolved to. It may throw to say the row cannot be set up, which
   * leaves that file `invalid` with `unknown-model`. The file says why only for a
   * `ModelSetupError`; the cause of any other error goes to the host's log. Required with
   * `agentSource`.
   */
  readonly generate?: (row: BackendDescriptor) => GenerateFunction;
  /**
   * How a catalog row that declares native decision kinds (`row.decisions`) becomes the
   * `DecisionModel` that answers them. The host supplies it for the same reason as `generate`: it
   * holds the credentials. It may throw to say the row cannot be set up, and the decision is then
   * refused `NOT_CONFIGURED`. Absent, no row answers natively and the adapter or the fallback does.
   */
  readonly decide?: (row: BackendDescriptor) => DecisionModel;
}

/** What is wrong with a plugin's configuration, seen against the providers it contributes. */
export type ProviderChecker = (check: {
  /** The plugin whose configuration is checked. */
  readonly plugin: string;
  /** The plugin's configuration, as its schema parsed it (`{}` when it has none). */
  readonly configuration: unknown;
  /** The providers the plugin contributed, each with its resolved rows. */
  readonly providers: readonly PluginProviderContribution[];
}) =>
  | readonly { readonly field: string; readonly message: string }[]
  | Promise<readonly { readonly field: string; readonly message: string }[]>;

/** Builds the catalog rows from what the running plugins contributed. */
export type CatalogFactory = (
  contributions: PluginModelContributions,
) => readonly BackendDescriptor[] | Promise<readonly BackendDescriptor[]>;

/**
 * Bureau's model namespace, exposed as `Bureau.models`: the catalog the deployment offers, the
 * `generate` for a row, and the plan a request would be given.
 */
export interface Models {
  /**
   * The catalog as it is now. Synchronous and side-effect-free, it returns the identical frozen
   * object until {@link Models.replace} commits a change. `revision` is `1` at boot and Bureau
   * increments it on every `replace`; `stale` is always `false`; `generatedAt` is the runtime
   * clock's time at the commit.
   */
  catalog(): ModelCatalog;
  /**
   * Replaces every row and returns the new catalog. Rows are stamped
   * `source: 'operator-override'`, the revision increments, and agent files are validated again
   * against the new rows.
   */
  replace(rows: readonly BackendDescriptor[]): ModelCatalog;
  /**
   * The `generate` for a catalog row, from {@link ModelsOptions.generate}. Throws what that
   * function throws, and throws `NOT_CONFIGURED` when the host supplied none.
   */
  generate(row: BackendDescriptor): GenerateFunction;
  /**
   * The native `DecisionModel` for a catalog row, from {@link ModelsOptions.decide}. Throws what
   * that function throws, and throws `NOT_CONFIGURED` when the host supplied none.
   */
  decide(row: BackendDescriptor): DecisionModel;
  /**
   * Builds the full `SelectionPlan` a request would be given against the current catalog and
   * `modelPolicy`. Synchronous and side-effect-free: it starts no run and dispatches no event.
   */
  plan(request: PlanSelectionRequest): SelectionPlan;
  /**
   * The catalog row that summarizes a conversation when an agent compacts its context: the row
   * the `context.summarizerModel` setting names, as `<provider>/<model>` or an alias of one, read
   * on every call. `undefined` when the setting is unset, or when no row of the catalog as it is
   * now matches it or the matching row is retired or `unavailable` (a `replace` can remove or turn off the
   * row after the setting was written).
   */
  summarizer(): BackendDescriptor | undefined;
}

/**
 * Whether a catalog row is offered for agent resolution. Every resolver of a model name to a row
 * (`resolveModelDescriptor`, `allowedDescriptorsOfFileAgent`, `findCatalogRow`) calls this, so a
 * new condition is added here once.
 */
export function isOfferedCatalogRow(row: BackendDescriptor): boolean {
  return row.lifecycle !== 'retired' && row.decisions?.only !== true;
}

/**
 * The row of `rows` that `name` (`<provider>/<model>`, the model or one of its aliases) names, or
 * `undefined` when none does.
 */
export function findCatalogRow(
  rows: readonly BackendDescriptor[],
  name: string,
): BackendDescriptor | undefined {
  return findRowWhere(rows, name, isOfferedCatalogRow);
}

/**
 * The row `decisions.model` names (COR-2154): found by the same `<provider>/<model>` rule as
 * {@link findCatalogRow}, so it is separate from the agent resolvers and a row an agent cannot use
 * can still decide. A retired row is not found.
 */
export function findDecisionRow(
  rows: readonly BackendDescriptor[],
  name: string,
): BackendDescriptor | undefined {
  return findRowWhere(rows, name, (row) => row.lifecycle !== 'retired');
}

function findRowWhere(
  rows: readonly BackendDescriptor[],
  name: string,
  offered: (row: BackendDescriptor) => boolean,
): BackendDescriptor | undefined {
  const slash = name.indexOf('/');
  if (slash < 1) return undefined;
  const provider = name.slice(0, slash);
  const model = name.slice(slash + 1);
  return rows.find(
    (row) =>
      offered(row) &&
      row.provider === provider &&
      (row.model === model || row.aliases.some((alias) => alias.alias === model)),
  );
}

/** What {@link createModels} reads from the Bureau that is constructing it. */
export interface ModelsDependencies<D extends AgentDefinitions> {
  readonly options: ModelsOptions | undefined;
  /** The only clock this module reads: stamps `generatedAt` on the boot catalog and on `replace`. */
  readonly now: () => string;
  /** Builds the error `generate` throws when the host supplied no `generate`. */
  readonly notConfigured: () => Error;
  /** Refuses malformed input, as `BAD_REQUEST`. */
  readonly badRequest: (message: string) => never;
  /** Called after a `replace` commits, so agent files are validated against the new rows. */
  readonly onReplace: () => void;
  readonly agents: D;
  /** The settings in force, read on every {@link Models.summarizer} call. Defaults to none set. */
  readonly settings?: () => Pick<SettingsValues, 'context.summarizerModel'>;
  /** The model policy, or a function that reads it each time a plan is made (COR-1710). */
  readonly modelPolicy:
    BureauModelPolicyOptions | (() => BureauModelPolicyOptions | undefined) | undefined;
}

/**
 * Recursively clones an object graph and freezes the clone at every level, so a caller keeps its
 * own rows mutable and the catalog never changes under a reader.
 */
function deepCloneAndFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item: unknown) => deepCloneAndFreeze(item))) as T;
  }
  const clone: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    clone[key] = deepCloneAndFreeze(nested);
  }
  return Object.freeze(clone) as T;
}

function stamp(rows: readonly BackendDescriptor[]): readonly BackendDescriptor[] {
  return Object.freeze(
    rows.map((row) => deepCloneAndFreeze({ ...row, source: 'operator-override' as const })),
  );
}

/** Checks `rows` before anything reads them: an array of rows that each name a provider and a model. */
function validateRows(
  rows: unknown,
  label: string,
  badRequest: (message: string) => never,
): asserts rows is readonly BackendDescriptor[] {
  if (!Array.isArray(rows)) badRequest(`${label} must be an array of catalog rows`);
  for (const row of rows as readonly unknown[]) {
    const candidate = row as Partial<BackendDescriptor> | null;
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      typeof candidate.provider !== 'string' ||
      typeof candidate.model !== 'string'
    ) {
      badRequest(`${label} must hold only rows that name a "provider" and a "model"`);
    }
  }
}

/**
 * Refuses a malformed `models` option, as `BAD_REQUEST`, before `createBureau` opens anything.
 * The caller owns `options`, so nothing here keeps a reference to it.
 */
export function validateModelsOptions(
  options: unknown,
  badRequest: (message: string) => never,
): asserts options is ModelsOptions | undefined {
  if (options === undefined) return;
  if (typeof options !== 'object' || options === null) {
    badRequest('"options.models" must be an object');
  }
  const { catalog, generate, decide } = options as {
    catalog?: unknown;
    generate?: unknown;
    decide?: unknown;
  };
  if (catalog !== undefined && typeof catalog !== 'function') {
    validateRows(catalog, '"options.models.catalog"', badRequest);
  }
  if (generate !== undefined && typeof generate !== 'function') {
    badRequest('"options.models.generate" must be a function');
  }
  if (decide !== undefined && typeof decide !== 'function') {
    badRequest('"options.models.decide" must be a function');
  }
}

/** Builds Bureau's model namespace. */
export function createModels<D extends AgentDefinitions>(
  dependencies: ModelsDependencies<D>,
): Models {
  const { options, now } = dependencies;
  // Composition resolves a factory before this runs, so one that is still here is a Bureau bug.
  const given = options?.catalog;
  if (typeof given === 'function') {
    throw new Error('The models.catalog factory was not resolved by plugin composition.');
  }
  const supplied = given;
  let catalog: ModelCatalog = Object.freeze({
    revision: 1,
    // No catalog given: Bureau holds no model of its own; a provider plugin contributes its rows.
    descriptors: supplied === undefined ? Object.freeze([]) : stamp(supplied),
    generatedAt: now(),
    stale: false,
    projection: 'privileged' as const,
  });
  const generateFor = options?.generate;
  const decideFor = options?.decide;
  const settings =
    dependencies.settings ?? ((): Pick<SettingsValues, 'context.summarizerModel'> => ({}));
  const planner = createModelPolicyPlanner({
    agents: dependencies.agents,
    models: { catalog: () => catalog },
    ...(dependencies.modelPolicy === undefined ? {} : { modelPolicy: dependencies.modelPolicy }),
  });
  const models: Models = {
    catalog: () => catalog,
    replace(rows) {
      validateRows(rows, '"rows"', dependencies.badRequest);
      catalog = Object.freeze({
        revision: catalog.revision + 1,
        descriptors: stamp(rows),
        generatedAt: now(),
        stale: false,
        projection: 'privileged' as const,
      });
      dependencies.onReplace();
      return catalog;
    },
    generate(row) {
      if (generateFor === undefined) throw dependencies.notConfigured();
      return generateFor(row);
    },
    decide(row) {
      if (decideFor === undefined) throw dependencies.notConfigured();
      return decideFor(row);
    },
    plan: (request) => planner.plan(request),
    summarizer() {
      const name = settings()['context.summarizerModel'];
      if (name === undefined) return undefined;
      const row = findCatalogRow(catalog.descriptors, name);
      return row === undefined || row.availability === 'unavailable' ? undefined : row;
    },
  };
  return Object.freeze(models);
}
