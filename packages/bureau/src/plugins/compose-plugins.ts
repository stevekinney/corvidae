/**
 * COR-1879 — plugin composition: what `createBureau` does with `plugins` before anything else.
 *
 * Plugins load in the P-COR-96 order: the built-in `bureau` plugin (COR-1890), then package plugins in
 * the order the host gives them, then folder plugins by folder name. Each enabled plugin's configuration is parsed, its `setup` runs once with
 * storage confined to `plugin:<name>:`, and what it returns is checked against every name already
 * held (Bureau's own, the host's, and earlier plugins'). The first holder of a name keeps it: a
 * later plugin that claims a held name is `skipped` whole with `name-clash`, so none of its
 * contributions is registered. A plugin that passes registers every contribution through the
 * option it belongs to (`contributionCatalog`, `agentContributions`, `validators`, `hooks`,
 * `formatters`, `decisions`, `scorers`, the agent catalog, the agent tool catalog and the
 * `memory` factory; a declared event is read from the plugin's record by `plugins.events()`), and the providers they contribute reach the `models.catalog` factory, so the rest of construction never needs to know a plugin was involved.
 *
 * A disabled plugin registers nothing. Its `setup` still runs once, isolated, only to read the code
 * agents the agent catalog lists as `unavailable` (COR-2009); see `agentsOfDisabledPlugin`.
 *
 * @module compose-plugins
 */

import type {
  GuardrailFamily,
  PluginContributions,
  PluginHook,
  PluginHost,
  PluginMemoryGate,
  PluginPanel,
  PluginPanelPlacement,
  PluginSecrets,
  PluginSetupContext,
  PluginSetupResult,
} from '@lostgradient/interborough-plugin';
import {
  createPluginStorage,
  guardrailId,
  isGuardrailFactory,
  isPluginName,
} from '@lostgradient/interborough-plugin';
import type { GovernedMemory } from '@lostgradient/memory';
import { type GuardrailEntry, guardrailActionOf, guardrailOf } from '@lostgradient/operative';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import {
  type DetectorContext,
  formatToolId,
  fromNamespacedToolName,
  parseToolId,
  PROVIDER_TOOL_NAME_LIMIT,
  readToolTitle,
  toNamespacedToolName,
  type Tool,
} from 'armorer';

import type { AgentDefinitions, CodeAgentDetails, UnavailableCodeAgent } from '../agent-catalog';
import type { AgentContributions } from '../agent-contributions';
import { WORKER_PROVIDER } from '../agent-file-worker';
import { isPublishedEventKind } from '../bureau-event-catalog';
import type { AgentSource } from '../sources/definition-source';
import {
  assertInterceptorHooks,
  createAgentContributions,
  guardrailContractFault,
} from '../agent-contributions';
import { REACTION_MAXIMUM_ATTEMPTS, isReactionMaxAttempts } from '../hooks/hook-types';
import { HOST_PANEL_OPERATIONS } from '../http/host-panel-operations';
import { resolveDiagnosticSink } from '../serialization';
import { createToolApprovalHooks } from '../tool-approval';
import type { BureauOptions } from '../bureau-types/options';
import { RUN_TIMELINE_TOOL_NAME } from '../run-timeline-tool';
import { TASKS_EXPLAIN_TOOL_NAME } from '../tasks-explain-tool';
import { WORKFLOW_TOOL_NAMES } from '../workflow-tools';
import {
  createVersionedCatalog,
  VERSIONED_CATALOG_KINDS,
  type VersionedCatalog,
} from '../versioned-catalog';
import { createClaims, type Claim, type Claims } from './plugin-claims';
import {
  EVENT_PAYLOAD_NODE_BUDGET,
  isEventPayload,
  judgeEventPayload,
} from './plugin-event-payload';
import { lateHostApi, type PluginRecord } from './plugin-registry';
import {
  createPluginSecretGate,
  gatedContributions,
  type PluginSecretGate,
} from './plugin-secret-gate';
import { pluginTool } from './plugin-tools';
import { assertTriggerKindShape } from '../trigger-kind-shape';
import type {
  BureauPluginEntry,
  BureauPluginSettings,
  PluginClashParty,
  PluginContributionKind,
  PluginContribution,
  PluginMemoryContributions,
  PluginModelContributions,
  HookInvalidPath,
  PluginProblem,
  PluginProviderContribution,
} from './plugin-types';

/** The options composition reads: `BureauOptions` once its definition sources are layered into one. */
export type ComposableOptions = Omit<BureauOptions, 'agentSource' | 'agents'> & {
  readonly agentSource?: AgentSource | undefined;
  readonly agents?: AgentDefinitions | undefined;
};

/** What composition hands the rest of construction. */
export interface ComposedPlugins<O extends ComposableOptions> {
  readonly terminalReviewReleases: ReadonlyMap<
    string,
    { plugin: string; release: NonNullable<PluginContributions['releases']>[number] }
  >;
  /** The options with every running plugin's contributions folded in, and `memory` built. */
  readonly options: O;
  /** The contributed tools, by the `plugin:name` an agent file names them with. */
  readonly tools: Readonly<Record<string, Tool>>;
  /** Every plugin, in load order, with what composition found. */
  readonly records: readonly PluginRecord[];
  /**
   * The content of the running plugins that ship some (COR-1897), in load order. A plugin that is
   * disabled, skipped or failed ships none. The `content` URL is the plugin's own; reading it is
   * the host's, through {@link BureauOptions.pluginAgentSource} and
   * {@link BureauOptions.pluginWorkflowSource}.
   */
  readonly shippedContent: readonly { readonly plugin: string; readonly content: URL }[];
  /**
   * COR-2009 — the code agents of the disabled plugins, in load order, which the agent catalog
   * lists `unavailable` (`Plugin Demo is disabled`) so they can be read and duplicated, never run.
   * See {@link agentsOfDisabledPlugin} for how they are read without the plugin running.
   */
  readonly unavailableAgents: readonly UnavailableCodeAgent[];
  /**
   * COR-2236 — the tools the disabled plugins contribute, by the `plugin:name` an agent file names
   * them with, read with their agents. An agent file may name one before its plugin is enabled: the
   * file is `needs-setup` until then.
   */
  readonly unavailableTools: readonly string[];
  /**
   * COR-2233 — what each running plugin's code agent says beyond the agent itself, by the
   * `plugin:name` the catalog holds it under: the version a run pins (its own `version`, else the
   * plugin's), its `title` and its `visibility`.
   */
  readonly agentDetails: Readonly<Record<string, CodeAgentDetails>>;
  /**
   * Starts following the host's `watch` for every running plugin's declared secrets, so a saved or
   * removed secret changes what its contributions do with no restart. Returns the function that
   * stops following. Called once construction can stop it again at shutdown.
   */
  readonly watchSecrets: () => () => void;
  /**
   * COR-2164 — the store every plugin's own storage (`plugin:<name>:`) is a prefix of: the Bureau's
   * `storage`, or the in-memory one composition made when it has none. The workflow runtime keeps a
   * trigger's per-file state in the same store, under the plugin's prefix.
   */
  readonly storage: Storage;
}

const HOST_PARTY: PluginClashParty = Object.freeze({ source: 'built-in', location: 'host' });

function folderName(location: string): string {
  const segments = location.split(/[/\\]/u).filter((segment) => segment !== '');
  return segments.at(-1) ?? location;
}

/** Built-in plugins first, then package plugins in the order given, then folder plugins by folder name. */
export function pluginLoadOrder(entries: readonly BureauPluginEntry[]): BureauPluginEntry[] {
  const builtIn = entries.filter((entry) => entry.source === 'built-in');
  const packages = entries.filter((entry) => entry.source === 'package');
  const folders = entries
    .filter((entry) => entry.source === 'folder')
    .toSorted((a, b) => {
      const left = folderName(a.location);
      const right = folderName(b.location);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  return [...builtIn, ...packages, ...folders];
}

function settingsOf(
  settings: Readonly<Record<string, BureauPluginSettings>> | undefined,
  name: string,
): BureauPluginSettings {
  return settings !== undefined && Object.hasOwn(settings, name) ? (settings[name] ?? {}) : {};
}

function isEnabled(entry: BureauPluginEntry, settings: BureauPluginSettings): boolean {
  if (entry.descriptor.required === true) return true;
  return settings.enabled ?? entry.descriptor.enabled ?? true;
}

function configurationProblems(
  entry: BureauPluginEntry,
  settings: BureauPluginSettings,
): { readonly value: unknown } | { readonly problems: PluginProblem[] } {
  const schema = entry.descriptor.configuration;
  const given = settings.configuration ?? {};
  if (schema === undefined) return { value: given };
  const parsed = schema.safeParse(given);
  if (parsed.success) return { value: parsed.data };
  return {
    problems: parsed.error.issues.map((issue) => ({
      code: 'configuration-invalid',
      field: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  };
}

function secretKeysOf(entry: BureauPluginEntry): ReadonlySet<string> {
  return new Set(
    (entry.descriptor.secrets ?? []).map((declaration) =>
      typeof declaration === 'string' ? declaration : declaration.key,
    ),
  );
}

/** The text that stands in a problem message for a secret value the plugin was handed. */
export const REDACTED_SECRET = '[redacted]';

/**
 * The plugin's view of the secrets, only the keys it declared, and `redact`, which removes from a
 * message every value this view has handed out so far. A plugin that quotes a secret in an error
 * would otherwise put it in `plugins.list()`.
 */
function pluginSecretsOf(
  entry: BureauPluginEntry,
  secrets: BureauOptions['pluginSecrets'],
): { readonly secrets: PluginSecrets; readonly redact: (message: string) => string } {
  const declared = secretKeysOf(entry);
  const handedOut = new Set<string>();
  return {
    secrets: {
      get: async (key) => {
        if (!declared.has(key)) {
          throw new TypeError(
            `Plugin "${entry.descriptor.name}" did not declare the secret "${key}".`,
          );
        }
        const value = secrets === undefined ? undefined : await secrets.get(key);
        if (typeof value === 'string' && value !== '') handedOut.add(value);
        return value;
      },
    },
    redact: (message) => {
      let redacted = message;
      // Longest first, so a secret that contains another is removed whole.
      for (const value of [...handedOut].toSorted((a, b) => b.length - a.length)) {
        redacted = redacted.replaceAll(value, REDACTED_SECRET);
      }
      return redacted;
    },
  };
}

/** The message of `error`, with every secret the plugin was handed removed. */
export function messageOf(error: unknown, redact: (message: string) => string): string {
  return redact(error instanceof Error ? error.message : String(error));
}

/** What the plugin claims and registers, before it is checked against what is held. */
interface PluginContributionPlan {
  readonly claims: readonly Claim[];
  readonly listings: readonly PluginContribution[];
  readonly tools: ReadonlyMap<string, Tool>;
}

/** The points at which a memory guardrail that declares no `gates` runs. */
const MEMORY_GATES: readonly PluginMemoryGate[] = ['admission', 'recall'];

/** The actions an input, output and tool-call guardrail may carry (COR-2104). */
const GUARDRAIL_ACTIONS: Readonly<Record<'input' | 'output' | 'tools', readonly string[]>> = {
  input: ['block', 'warn', 'sanitize', 'tripwire'],
  output: ['block', 'warn', 'redact', 'tripwire'],
  tools: ['block', 'warn', 'tripwire'],
};

/**
 * Checks what every guardrail says about itself (COR-2118): a non-empty `description`, and for a
 * factory a Zod schema to parse an agent's configuration with, so a plugin that returns neither is
 * skipped at setup instead of listing a guardrail nobody can tell apart or failing the agents that
 * choose it.
 */
function checkGuardrailContract(family: GuardrailFamily, guardrail: unknown): void {
  const { name } = guardrail as { readonly name?: unknown };
  const fault = guardrailContractFault(guardrail);
  if (fault === 'description') {
    throw new TypeError(
      `setup returned the ${family} guardrail "${String(name)}" without a description: every guardrail says what it guards.`,
    );
  }
  if (fault === 'factory') {
    throw new TypeError(
      `setup returned the ${family} guardrail factory "${String(name)}" without a configuration schema and a create function.`,
    );
  }
}

/**
 * The name of a guardrail entry, after checking the action it carries is one its family has, so a
 * plugin that returns another is skipped at setup instead of failing the runs that use it, and the
 * guardrail's own contract ({@link checkGuardrailContract}).
 */
function checkedGuardrailName(
  family: 'input' | 'output' | 'tools',
  entry: GuardrailEntry<{ readonly name: string }, string>,
): string {
  const guardrail = guardrailOf(entry);
  const { name } = guardrail;
  const action = guardrailActionOf(entry, GUARDRAIL_ACTIONS[family][0]!);
  if (!GUARDRAIL_ACTIONS[family].includes(action)) {
    throw new TypeError(
      `setup returned the ${family} guardrail "${name}" with the action ${JSON.stringify(action)}: it is one of ${GUARDRAIL_ACTIONS[family].join(', ')}.`,
    );
  }
  checkGuardrailContract(family, guardrail);
  return name;
}

/** A `ui://` resource URI: the scheme, then a host and path with no whitespace. */
const PANEL_URI_PATTERN = /^ui:\/\/\S+$/;

/** The path of a `page` placement: lowercase segments of letters, digits and hyphens (COR-2212). */
const PANEL_PAGE_PATH_PATTERN = /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*$/;

/** The sidebar groups a `page` placement may sit in; `home` is the host's own. */
const PANEL_SIDEBAR_GROUPS: readonly string[] = ['work', 'build', 'system'];

/**
 * Throws a `TypeError` when `placement` of the panel `app` is not one the host can place: another
 * `kind`, a `page` group outside {@link PANEL_SIDEBAR_GROUPS}, a `page` path outside
 * {@link PANEL_PAGE_PATH_PATTERN}, or a `chat-tool` agent tool the Bureau does not hold (checked
 * only when it is given its agent tools, and the workflow tools it adds itself always pass). The
 * `sidebar.icon` is not checked here (COR-2212).
 */
function checkPlacement(
  app: PluginPanel,
  placement: PluginPanelPlacement,
  agentTools: AgentSource['tools'] | undefined,
): void {
  const refusal = (reason: string): TypeError =>
    new TypeError(`setup returned the panel "${app.name}" with ${reason}.`);
  // A plugin's value may hold what the type forbids: an entry that is no object has no fields to
  // read, so it is refused before they are.
  const entry: unknown = placement;
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw refusal(`a placement that is not an object (${JSON.stringify(entry) ?? String(entry)})`);
  }
  const { kind, path, sidebar, agentTool, when } = entry as {
    kind?: unknown;
    path?: unknown;
    sidebar?: unknown;
    agentTool?: unknown;
    when?: unknown;
  };
  if (kind === 'page') {
    if (typeof path !== 'string' || !PANEL_PAGE_PATH_PATTERN.test(path)) {
      throw refusal(
        `a page placement at ${JSON.stringify(path)}, which is not a path of lowercase segments (letters, digits and hyphens, each starting with a letter) such as "reviews/queue"`,
      );
    }
    if (sidebar !== undefined) {
      const group: unknown =
        typeof sidebar === 'object' && sidebar !== null ? Reflect.get(sidebar, 'group') : undefined;
      if (typeof group !== 'string' || !PANEL_SIDEBAR_GROUPS.includes(group)) {
        throw refusal(
          `a page placement in the sidebar group ${JSON.stringify(group)}, which is not one of ${PANEL_SIDEBAR_GROUPS.join(', ')}`,
        );
      }
    }
  } else if (kind === 'chat-tool') {
    // The host lists the id to Chat, which reads it as text, so a value that is not would fail
    // the whole listing for every panel.
    if (typeof agentTool !== 'string' || agentTool === '') {
      throw refusal(
        `a chat-tool placement whose agent tool ${JSON.stringify(agentTool)} is not a name`,
      );
    }
    if (
      agentTools !== undefined &&
      !Object.hasOwn(agentTools, agentTool) &&
      !WORKFLOW_TOOL_NAMES.some((name) => agentTool === `bureau:${name}`) &&
      agentTool !== `bureau:${RUN_TIMELINE_TOOL_NAME}` &&
      agentTool !== `bureau:${TASKS_EXPLAIN_TOOL_NAME}`
    ) {
      throw new TypeError(
        `setup returned the panel "${app.name}" opened from unknown agent tool "${agentTool}".`,
      );
    }
  } else if (kind === 'run') {
    // Only a condition the run's page can read: a value it would read as "every run" by accident
    // is refused, so a plugin that means "failed" never shows its panel on every page.
    if (when !== undefined && when !== 'failed') {
      throw refusal(
        `a run placement with the condition ${JSON.stringify(when) ?? typeof when}, which is not "failed"`,
      );
    }
  } else {
    throw refusal(
      `a placement of kind ${JSON.stringify(kind)}, which is not page, run or chat-tool`,
    );
  }
}

/**
 * What `contributions` claims and registers. Throws when a contribution cannot be registered: a
 * name outside the plugin name grammar (which also keeps `plugin__name` injective), a tool that
 * cannot be rebuilt or whose provider name `plugin__name` is longer than the
 * {@link PROVIDER_TOOL_NAME_LIMIT} OpenAI and Gemini accept, or an embedder whose dimension is not
 * a positive integer. The caller turns the
 * throw into the plugin's `setup-failed`, so a malformed plugin is skipped rather than failing
 * `createBureau`.
 */
function planOf(
  plugin: string,
  version: string,
  contributions: PluginContributions,
  gate: PluginSecretGate | undefined,
  agentTools: AgentSource['tools'] | undefined,
): PluginContributionPlan {
  const claims: Claim[] = [];
  const listings: PluginContribution[] = [];
  const tools = new Map<string, Tool>();
  const contribute = (
    kind: PluginContribution['kind'],
    name: string,
    id?: string,
    title?: string,
    claimName?: string,
  ) => {
    if (!isPluginName(name)) {
      throw new TypeError(
        `setup returned ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind} named ${JSON.stringify(name)}: a contribution name starts with a lowercase letter and uses only lowercase letters, digits and hyphens, ending in a letter or digit.`,
      );
    }
    const contributionId = id ?? formatToolId({ namespace: plugin, name });
    claims.push({ space: kind, name: claimName ?? formatToolId({ namespace: plugin, name }) });
    listings.push({ kind, id: contributionId, ...(title === undefined ? {} : { title }) });
  };
  for (const tool of contributions.tools ?? []) {
    const rebuilt = pluginTool(tool, plugin, version, gate);
    contribute('tool', rebuilt.name, rebuilt.id, readToolTitle(rebuilt.metadata));
    const providerName = toNamespacedToolName(rebuilt.identity);
    if (providerName.length > PROVIDER_TOOL_NAME_LIMIT) {
      throw new TypeError(
        `setup returned the tool "${formatToolId({ namespace: plugin, name: rebuilt.name })}", which a provider would call "${providerName}" (${providerName.length} characters); providers accept at most ${PROVIDER_TOOL_NAME_LIMIT}.`,
      );
    }
    tools.set(formatToolId({ namespace: plugin, name: rebuilt.name }), rebuilt);
  }
  for (const activity of contributions.activities ?? []) contribute('activity', activity.name);
  for (const kind of contributions.triggers ?? []) {
    // A malformed kind is the plugin's `setup-failed`, not a listener that retries forever, a 503
    // for every request, or an error that stops the Bureau (COR-2168).
    assertTriggerKindShape(formatToolId({ namespace: plugin, name: kind.name }), kind);
    contribute('trigger', kind.name);
  }
  for (const validator of contributions.validators ?? []) {
    contribute('validator', validator.identity.name);
  }
  // A guardrail's name is claimed within its family, so one name may serve more than one.
  const guardrail = (
    kind: 'guardrail' | 'memory-detector',
    family: GuardrailFamily,
    name: string,
  ) => contribute(kind, name, undefined, undefined, guardrailId(plugin, family, name));
  for (const detector of contributions.guardrails?.input ?? []) {
    guardrail('guardrail', 'input', checkedGuardrailName('input', detector));
  }
  for (const validator of contributions.guardrails?.output ?? []) {
    guardrail('guardrail', 'output', checkedGuardrailName('output', validator));
  }
  for (const validator of contributions.guardrails?.tools ?? []) {
    // A factory carries no action: the validator it builds carries its own.
    const action = isGuardrailFactory(validator) ? 'block' : (validator.action ?? 'block');
    if (!GUARDRAIL_ACTIONS.tools.includes(action)) {
      throw new TypeError(
        `setup returned the tools guardrail "${validator.name}" with the action ${JSON.stringify(action)}: it is one of ${GUARDRAIL_ACTIONS.tools.join(', ')}.`,
      );
    }
    checkGuardrailContract('tools', validator);
    guardrail('guardrail', 'tools', validator.name);
  }
  for (const interceptor of contributions.interceptors ?? []) {
    contribute('interceptor', interceptor.name);
  }
  for (const kind of contributions.reactions ?? []) contribute('reaction', kind.name);
  for (const provider of contributions.providers ?? []) {
    if (provider.name === WORKER_PROVIDER) {
      throw new TypeError(
        `setup returned a provider named "${WORKER_PROVIDER}", which is reserved for the agents that run on a paired Worker (COR-3670).`,
      );
    }
    contribute('provider', provider.name);
    // The host resolves a generate by the bare provider name, so the name is held across plugins.
    claims.push({ space: 'provider-name', name: provider.name });
    for (const row of provider.rows ?? []) {
      // A row names the provider that serves it; a stray one would never find its definition.
      if (row.provider !== provider.name) {
        throw new TypeError(
          `setup returned the provider "${provider.name}" with a catalog row for the provider "${row.provider}": a row's provider is the name of the definition that carries it.`,
        );
      }
    }
  }
  for (const embedder of contributions.embedders ?? []) {
    // Memory's embedder registry refuses this inside the host's `memory` factory, where it would
    // fail construction instead of skipping the plugin.
    if (!Number.isSafeInteger(embedder.dimensions) || embedder.dimensions <= 0) {
      throw new TypeError(
        `setup returned the embedder "${embedder.name}" with dimension ${String(embedder.dimensions)}, which is not a positive integer.`,
      );
    }
    // Memory records the model in the profile it embeds with, and its registry refuses a blank one
    // inside the host's `memory` factory, where it would fail construction instead of skipping the
    // plugin.
    if (typeof embedder.model !== 'string' || embedder.model.trim() === '') {
      throw new TypeError(
        `setup returned the embedder "${embedder.name}" with a blank model: an embedder names the model it runs.`,
      );
    }
    contribute('embedder', embedder.name);
  }
  for (const detector of contributions.guardrails?.memory ?? []) {
    const { gates } = detector;
    if (
      gates !== undefined &&
      (gates.length === 0 || gates.some((at) => !MEMORY_GATES.includes(at)))
    ) {
      throw new TypeError(
        `setup returned the memory guardrail "${detector.name}" with gates ${JSON.stringify(gates)}: gates list "admission", "recall" or both, and are left out to run at both.`,
      );
    }
    checkGuardrailContract('memory', detector);
    guardrail('memory-detector', 'memory', detector.name);
  }
  for (const judge of contributions.scorers ?? []) contribute('scorer', judge.name);
  for (const app of contributions.panels ?? []) {
    // A host serves the page by this URI alone, so it must be a `ui://` resource and unique.
    if (!PANEL_URI_PATTERN.test(app.uri)) {
      throw new TypeError(
        `setup returned the panel "${app.name}" with the URI "${app.uri}", which is not a ui:// resource URI.`,
      );
    }
    // The URI is global to a host, so a plugin may serve only under its own name: that keeps two
    // plugins from squatting each other's pages, and a name another plugin owns is never theirs (COR-2210).
    if (!app.uri.startsWith(`ui://${plugin}/`)) {
      throw new TypeError(
        `setup returned the panel "${app.name}" with the URI "${app.uri}", which is outside the plugin's namespace: a panel URI begins ui://${plugin}/.`,
      );
    }
    // A panel calls Bureau operations through the host, so every tool it may call is a Bureau tool.
    // Refusing the entry here fails setup once, rather than every call it would have refused.
    for (const tool of app.allowedTools) {
      if (!tool.startsWith('bureau.')) {
        throw new TypeError(
          `setup returned the panel "${app.name}" with the tool "${tool}" in allowedTools, which is not a Bureau tool: every allowedTools entry begins bureau.`,
        );
      }
    }
    // A page panel declares a placement and needs no MCP opener, so the tool link is optional.
    if (app.opensFromTool !== undefined && !app.allowedTools.includes(app.opensFromTool)) {
      throw new TypeError(
        `setup returned the panel "${app.name}" opened from "${app.opensFromTool}", which is not one of its allowedTools.`,
      );
    }
    for (const tool of app.hostOnlyTools ?? []) {
      if (!app.allowedTools.includes(tool) || !tool.startsWith('bureau.')) {
        throw new TypeError(
          `setup returned the panel "${app.name}" with host-only tool "${tool}" outside its Bureau allowlist.`,
        );
      }
      // `/jsonrpc` also answers operations no MCP client may call, so a panel reaches only the
      // operations the Bureau lists as open to host panels (COR-2208).
      if (!HOST_PANEL_OPERATIONS.has(tool)) {
        throw new TypeError(
          `setup returned the panel "${app.name}" with host-only tool "${tool}", which is not an operation open to host panels.`,
        );
      }
    }
    for (const placement of app.placements ?? []) checkPlacement(app, placement, agentTools);
    // The title names the panel wherever a person reads it, as a workflow's title does.
    contribute('panel', app.name, undefined, app.title);
    claims.push({ space: 'panel-uri', name: app.uri });
    // A tool links to one page, so the host cannot serve two apps opened from the same tool. A
    // placement takes no claim: a page path or a chat tool names no tool another plugin holds, and
    // two plugins can both place a panel on a run's page (COR-2212).
    if (app.opensFromTool !== undefined)
      claims.push({ space: 'panel-tool', name: app.opensFromTool });
  }
  // A formatter may list a kind its plugin declares (COR-2225). The declaration holds that kind in
  // `event-kind`, so the formatter's own claim on it is kept apart and still catches a repeat.
  const ownKinds = new Set(
    (contributions.events ?? []).map((event) =>
      formatToolId({ namespace: plugin, name: event.name }),
    ),
  );
  for (const formatter of contributions.formatters ?? []) {
    contribute('formatter', formatter.name);
    for (const kind of formatter.eventKinds) {
      claims.push({ space: ownKinds.has(kind) ? 'declared-event-kind' : 'event-kind', name: kind });
    }
  }
  for (const declaration of contributions.events ?? []) {
    // The kind is `plugin:name`, so a plugin holds only kinds of its own: a clash is a name this
    // plugin declares twice, or one a host formatter already claims (COR-2223).
    if (!isPluginName(declaration.name)) {
      throw new TypeError(
        `setup returned an event named ${JSON.stringify(declaration.name)}: a contribution name starts with a lowercase letter and uses only lowercase letters, digits and hyphens, ending in a letter or digit.`,
      );
    }
    // The catalog lists these two as text, so a value that is not would fail the operation for everyone.
    const { description, version: ownVersion } = declaration as {
      description?: unknown;
      version?: unknown;
    };
    if (typeof description !== 'string' || description.trim() === '') {
      throw new TypeError(
        `setup returned the event "${declaration.name}" without a description: every event says what it means.`,
      );
    }
    if (ownVersion !== undefined && (typeof ownVersion !== 'string' || ownVersion === '')) {
      throw new TypeError(
        `setup returned the event "${declaration.name}" with a version that is not a non-empty string.`,
      );
    }
    if (!isEventPayload(declaration.payload)) {
      throw new TypeError(
        `setup returned the event "${declaration.name}" with a payload that is not a Zod object: an event's payload is z.object({ ... }).`,
      );
    }
    claims.push({
      space: 'event-kind',
      name: formatToolId({ namespace: plugin, name: declaration.name }),
    });
  }
  for (const agent of contributions.agents ?? []) contribute('agent', agent.name);
  for (const item of contributions.workflows ?? []) {
    contribute('workflow', item.name, undefined, item.title);
  }
  return { claims, listings, tools };
}

/** Everything the host already holds, which no plugin may take. */
function heldByHost(options: ComposableOptions): Claims {
  const claims = createClaims();
  // A plugin tool is keyed `plugin:name` in the agent tool catalog, the name a file uses, and a
  // provider sees it as `plugin__name`. A host tool keyed either way holds the name: one keyed
  // `plugin__name` (as a tool source's tools are) would reach the provider under the same name.
  for (const key of Object.keys(options.agentSource?.tools ?? {})) {
    const providerForm = fromNamespacedToolName(key);
    claims.hold(
      {
        space: 'tool',
        name:
          providerForm === undefined
            ? key
            : formatToolId({ namespace: providerForm.namespace, name: providerForm.name }),
      },
      HOST_PARTY,
    );
  }
  for (const entry of options.contributionCatalog?.entries('activity') ?? []) {
    claims.hold({ space: 'activity', name: entry.name }, HOST_PARTY);
  }
  for (const entry of options.contributionCatalog?.entries('trigger') ?? []) {
    claims.hold({ space: 'trigger', name: entry.name }, HOST_PARTY);
  }
  // A code workflow the host registered holds its name: a plugin's of the same `plugin:name` is
  // skipped, first loaded wins (O1b).
  for (const entry of options.contributionCatalog?.entries('workflow') ?? []) {
    claims.hold({ space: 'workflow', name: entry.name }, HOST_PARTY);
  }
  for (const validator of options.validators ?? []) {
    claims.hold({ space: 'validator', name: validator.identity.name }, HOST_PARTY);
  }
  for (const [id, held] of options.agentContributions?.guardrails ?? []) {
    const { namespace, name } = parseToolId(id);
    if (held.inputDetector !== undefined) {
      claims.hold({ space: 'guardrail', name: guardrailId(namespace, 'input', name) }, HOST_PARTY);
    }
    if (held.outputValidator !== undefined) {
      claims.hold({ space: 'guardrail', name: guardrailId(namespace, 'output', name) }, HOST_PARTY);
    }
    if (held.toolValidator !== undefined) {
      claims.hold({ space: 'guardrail', name: guardrailId(namespace, 'tools', name) }, HOST_PARTY);
    }
  }
  for (const id of options.agentContributions?.interceptors.keys() ?? []) {
    claims.hold({ space: 'interceptor', name: id }, HOST_PARTY);
  }
  for (const { plugin, kind } of options.hooks?.actionKinds ?? []) {
    claims.hold(
      { space: 'reaction', name: formatToolId({ namespace: plugin, name: kind.name }) },
      HOST_PARTY,
    );
  }
  for (const { plugin, formatter } of options.formatters ?? []) {
    claims.hold(
      { space: 'formatter', name: formatToolId({ namespace: plugin, name: formatter.name }) },
      HOST_PARTY,
    );
    for (const kind of formatter.eventKinds)
      claims.hold({ space: 'event-kind', name: kind }, HOST_PARTY);
  }
  for (const name of Object.keys(options.agents ?? {})) {
    claims.hold({ space: 'agent', name }, HOST_PARTY);
  }
  for (const judge of options.scorers?.list ?? []) {
    claims.hold({ space: 'scorer', name: judge.name }, HOST_PARTY);
  }
  // Embedders and memory guardrails reach memory only through the host's `memory` factory, which
  // holds no names composition can see; a plugin's embedder id is always `plugin:name`, so it never
  // meets memory's built-in `hashing`, and two plugins' ids are kept apart by the claims above.
  // Providers reach the host's `models.catalog` factory, not a held name; panels have no Bureau option, so no host entry holds a URI: the host reads them from `bureau.plugins.panels()`.
  return claims;
}

/**
 * The kinds a host option can already hold a name of, and so that {@link heldByHost} reserves.
 * `compose-plugins.test.ts` checks a host entry of each one refuses a plugin that claims it.
 */
export const HOST_HELD_KINDS: ReadonlySet<PluginContributionKind> = new Set([
  'tool',
  'activity',
  'trigger',
  'validator',
  'guardrail',
  'interceptor',
  'reaction',
  'formatter',
  'agent',
  'scorer',
  'workflow',
]);

/**
 * Whether a contribution of `kind` is registered with these options. A hook action kind needs
 * `hooks`, a scorer `scorers`, and an embedder or memory guardrail a `memory` factory;
 * without one the contribution goes nowhere, so the listing leaves it out.
 */
export function registersKind(kind: PluginContributionKind, options: ComposableOptions): boolean {
  switch (kind) {
    case 'reaction':
      return options.hooks !== undefined;
    case 'scorer':
      return options.scorers !== undefined;
    case 'embedder':
    case 'memory-detector':
      return typeof options.memory === 'function';
    default:
      return true;
  }
}

/** The accumulated contributions of every running plugin. */
class Contributed {
  readonly terminalReviewReleases = new Map<
    string,
    { plugin: string; release: NonNullable<PluginContributions['releases']>[number] }
  >();
  readonly tools: Record<string, Tool> = {};
  readonly activities: { plugin: string; version: string; result: PluginSetupResult }[] = [];
  readonly agentSources: { plugin: string; result: PluginSetupResult }[] = [];
  readonly validators: NonNullable<BureauOptions['validators']>[number][] = [];
  readonly validatorSources: {
    plugin: string;
    version: string;
    validator: NonNullable<BureauOptions['validators']>[number];
  }[] = [];
  readonly actionKinds: NonNullable<NonNullable<BureauOptions['hooks']>['actionKinds']>[number][] =
    [];
  readonly formatters: NonNullable<BureauOptions['formatters']>[number][] = [];
  readonly scorers: NonNullable<PluginContributions['scorers']>[number][] = [];
  readonly scorerSources: {
    plugin: string;
    version: string;
    scorer: NonNullable<PluginContributions['scorers']>[number];
  }[] = [];
  readonly agents: Record<string, unknown> = {};
  readonly agentDetails: Record<string, CodeAgentDetails> = {};
  readonly memory: {
    admission: PluginMemoryContributions['guardrails']['admission'][number][];
    recall: PluginMemoryContributions['guardrails']['recall'][number][];
    sources: PluginMemoryContributions['guardrails']['sources'][number][];
    embedders: PluginMemoryContributions['embedders'][number][];
  } = { admission: [], recall: [], sources: [], embedders: [] };
  readonly providers: PluginProviderContribution[] = [];

  add(
    plugin: string,
    version: string,
    result: PluginSetupResult,
    providers: readonly PluginProviderContribution[],
    tools: ReadonlyMap<string, Tool>,
    gate: PluginSecretGate | undefined,
  ): void {
    for (const release of result.releases ?? []) {
      const key = `${plugin}:${release.name}`;
      if (this.terminalReviewReleases.has(key))
        throw new Error(`Duplicate terminal review release: ${key}`);
      if (
        [...this.terminalReviewReleases.values()].some(
          (held) =>
            held.plugin === plugin &&
            held.release.agent === release.agent &&
            held.release.tool === release.tool &&
            held.release.toolRevision === release.toolRevision,
        )
      )
        throw new Error(`Ambiguous terminal review release: ${key}`);
      this.terminalReviewReleases.set(key, { plugin, release });
    }
    const id = (name: string) => formatToolId({ namespace: plugin, name });
    for (const [key, tool] of tools) this.tools[key] = tool;
    if (
      (result.activities?.length ?? 0) +
        (result.triggers?.length ?? 0) +
        (result.workflows?.length ?? 0) >
      0
    ) {
      this.activities.push({ plugin, version, result });
    }
    if (result.guardrails !== undefined || result.interceptors !== undefined) {
      this.agentSources.push({ plugin, result });
    }
    for (const validator of result.validators ?? []) {
      const contributed: NonNullable<BureauOptions['validators']>[number] = {
        ...validator,
        identity: { ...validator.identity, name: id(validator.identity.name) },
        validate: (input, signal) => validator.validate(input, signal),
      };
      this.validators.push(contributed);
      // COR-2111: the goal validator catalog names each validator's plugin and its version.
      this.validatorSources.push({ plugin, version, validator: contributed });
    }
    for (const kind of result.reactions ?? []) {
      // A delivery pins the kind's own version, else its plugin's (COR-1879). While a secret the
      // plugin declared is missing a delivery waits instead of failing, and the gate says when it
      // is saved (COR-2176).
      this.actionKinds.push({
        plugin,
        kind,
        version: kind.version ?? version,
        ...(gate === undefined
          ? {}
          : {
              availability: () => (gate.available() ? 'available' : 'needs-setup'),
              onAvailabilityChange: (listener) => gate.onChange(listener),
            }),
      });
    }
    for (const formatter of result.formatters ?? []) this.formatters.push({ plugin, formatter });
    for (const judge of result.scorers ?? []) {
      const contributed: NonNullable<PluginContributions['scorers']>[number] = {
        ...judge,
        name: id(judge.name),
        // The run's id (COR-2204) is the third argument: a wrapper that drops it leaves a plugin
        // scorer unable to file a decision under the run it scores.
        score: (run, signal, context) => judge.score(run, signal, context),
      };
      this.scorers.push(contributed);
      // COR-2200: the scorer catalog names each scorer's plugin and its version.
      this.scorerSources.push({ plugin, version, scorer: contributed });
    }
    for (const item of result.agents ?? []) {
      this.agents[id(item.name)] = item.agent;
      // A run pins the agent's own version, else its plugin's (COR-2233), as a delivery does.
      this.agentDetails[id(item.name)] = {
        plugin,
        version: item.version ?? version,
        title: item.title,
        visibility: item.visibility,
      };
    }
    this.providers.push(...providers);
    for (const detector of result.guardrails?.memory ?? []) {
      // One wrapper for both gates, named by its family-qualified identity (COR-2190), so the ledger
      // tells two plugins' `pii` apart. It calls the detector rather than spreading it: its methods
      // may live on a prototype. A throw still propagates, so a `detector-failure` carries the id too.
      const gates = detector.gates ?? MEMORY_GATES;
      const named = {
        name: guardrailId(plugin, 'memory', detector.name),
        detect: (input: string, context: DetectorContext) => detector.detect(input, context),
      };
      if (gates.includes('admission')) this.memory.admission.push(named);
      if (gates.includes('recall')) this.memory.recall.push(named);
      // COR-2192: the host folds each source into its policy revision, so a plugin change withdraws
      // evidence recalled under the old set. Gates are canonical: declaration order and repeats are not a change.
      this.memory.sources.push({
        id: named.name,
        plugin,
        version,
        gates: MEMORY_GATES.filter((point) => gates.includes(point)),
      });
    }
    for (const embedder of result.embedders ?? []) {
      this.memory.embedders.push({
        id: id(embedder.name),
        embedder: embedder.embed,
        dimension: embedder.dimensions,
        model: embedder.model,
        // COR-1898: `memory.embedder` may name it only while its plugin's secrets are set.
        ...(gate === undefined
          ? {}
          : { availability: () => (gate.available() ? 'available' : 'needs-setup') }),
      });
    }
  }
}

/** The providers a plugin's setup returned, each with the rows it carries. */
function providersOf(
  entry: BureauPluginEntry,
  configuration: unknown,
  result: PluginSetupResult,
): PluginProviderContribution[] {
  const declared = [...secretKeysOf(entry)];
  return (result.providers ?? []).map((provider) => ({
    plugin: entry.descriptor.name,
    definition: provider,
    configuration,
    // `providerSecretProblems` has refused every other case: one declared secret is the key.
    secretKey: provider.secretKey ?? declared[0],
    rows: provider.rows ?? [],
  }));
}

/**
 * The `provider-empty` problems of the providers that gave no `rows`: they would contribute no
 * model, which is never what a plugin meant by a provider (COR-2145). The plugin keeps running with its other contributions.
 */
function providerEmptyProblems(
  result: PluginSetupResult,
  providers: readonly PluginProviderContribution[],
): PluginProblem[] {
  // `providers` is `providersOf(result)`, one contribution per provider, in the same order.
  return (result.providers ?? []).flatMap((provider, index) =>
    provider.rows === undefined && providers[index]?.rows.length === 0
      ? [{ code: 'provider-empty' as const, provider: provider.name }]
      : [],
  );
}

/** The longest a hook's name is when a problem names it; the plugin chose it, so the wire never carries more. */
const HOOK_PROBLEM_NAME_LIMIT = 100;

/**
 * COR-2180 — checks the hooks `descriptor` declares, one by one, and returns the ones that hold
 * and a `hook-invalid` problem for each that does not, so a bad hook skips itself and never its
 * plugin. A hook is refused when its name is not text or repeats one before it, when its `reaction`
 * is not one of the plugin's own reactions, and when it lists no event kind or one that is not
 * published: a kind of the core catalog, or one a running plugin declares (`declaredKinds`, every
 * running plugin's, whatever the load order, plus this plugin's own). Everything else, the
 * configuration, the scope, and a kind of this plugin's own (which its reaction never runs on), is
 * checked as `hooks.create` checks it when the hook is reconciled, and a refusal there is the same
 * problem.
 */
function declaredHooksOf(
  descriptor: BureauPluginEntry['descriptor'],
  result: PluginSetupResult,
  declaredKinds: readonly string[],
): { readonly hooks: PluginHook[]; readonly problems: PluginProblem[] } {
  const hooks: PluginHook[] = [];
  const problems: PluginProblem[] = [];
  const declared = descriptor.hooks;
  if (!Array.isArray(declared)) return { hooks, problems };
  const reactions = new Set((result.reactions ?? []).map(({ name }) => name));
  const published = [
    ...declaredKinds,
    ...(result.events ?? []).map(({ name }) => formatToolId({ namespace: descriptor.name, name })),
  ];
  const names = new Set<string>();
  for (const hook of declared as readonly unknown[]) {
    const candidate = (typeof hook === 'object' && hook !== null ? hook : {}) as Partial<
      Record<keyof PluginHook, unknown>
    >;
    const { name, reaction, events } = candidate;
    const named = typeof name === 'string' ? name.slice(0, HOOK_PROBLEM_NAME_LIMIT) : '';
    const refuse = (path: HookInvalidPath): void => {
      problems.push({ code: 'hook-invalid', hook: named, path });
    };
    if (typeof name !== 'string' || name === '' || names.has(name)) {
      refuse('name');
      continue;
    }
    names.add(name);
    if (typeof reaction !== 'string' || !reactions.has(reaction)) {
      refuse('reaction');
      continue;
    }
    if (
      !Array.isArray(events) ||
      events.length === 0 ||
      !events.every((kind) => typeof kind === 'string' && isPublishedEventKind(kind, published))
    ) {
      refuse('events');
      continue;
    }
    const { configuration, scope } = candidate;
    hooks.push({
      name,
      events: [...(events as string[])],
      reaction,
      ...(configuration === undefined ? {} : { configuration }),
      ...(scope === undefined ? {} : { scope: scope as NonNullable<PluginHook['scope']> }),
    });
  }
  return { hooks, problems };
}

function catalogWith(
  host: VersionedCatalog | undefined,
  contributed: Contributed['activities'],
  validators: Contributed['validatorSources'],
  scorers: Contributed['scorerSources'],
): VersionedCatalog | undefined {
  if (contributed.length === 0 && validators.length === 0 && scorers.length === 0) return host;
  const catalog = createVersionedCatalog();
  for (const kind of VERSIONED_CATALOG_KINDS) {
    for (const entry of host?.entries(kind) ?? []) catalog.register(entry);
  }
  // COR-2111: a plugin's validators record who contributed them, which the goal validator
  // catalog reads back as each validator's source.
  for (const { plugin, version, validator } of validators) {
    const own = validator.identity;
    // An identity the goal validator catalog refuses is left for it to refuse, with its own message.
    if (
      typeof own.name !== 'string' ||
      own.name.length === 0 ||
      typeof own.version !== 'string' ||
      own.version.length === 0 ||
      own.version.includes('@')
    ) {
      continue;
    }
    catalog.register({
      kind: 'validator',
      name: validator.identity.name,
      version: validator.identity.version,
      value: validator,
      source: { name: plugin, version },
    });
  }
  // COR-2200: a plugin's scorers record who contributed them, which the sampler reads back as who
  // judged each score.
  for (const { plugin, version, scorer } of scorers) {
    // An identity the catalog refuses is left out, as a validator's is: the scorer still runs, and
    // its record then names no plugin.
    if (
      typeof scorer.name !== 'string' ||
      scorer.name.length === 0 ||
      typeof scorer.version !== 'string' ||
      scorer.version.length === 0 ||
      scorer.version.includes('@')
    ) {
      continue;
    }
    catalog.register({
      kind: 'scorer',
      name: scorer.name,
      version: scorer.version,
      value: scorer,
      source: { name: plugin, version },
    });
  }
  for (const { plugin, version, result } of contributed) {
    const source = { name: plugin, version };
    for (const activity of result.activities ?? []) {
      catalog.register({
        kind: 'activity',
        name: formatToolId({ namespace: plugin, name: activity.name }),
        version: activity.version,
        value: activity,
        source,
      });
    }
    for (const kind of result.triggers ?? []) {
      catalog.register({
        kind: 'trigger',
        name: formatToolId({ namespace: plugin, name: kind.name }),
        version: kind.version,
        value: kind,
        source,
      });
    }
    for (const item of result.workflows ?? []) {
      catalog.register({
        kind: 'workflow',
        name: formatToolId({ namespace: plugin, name: item.name }),
        version: item.version,
        value: item,
        source,
      });
    }
  }
  return catalog;
}

function agentContributionsWith(
  host: AgentContributions | undefined,
  contributed: Contributed['agentSources'],
): AgentContributions | undefined {
  if (contributed.length === 0) return host;
  const plugins = createAgentContributions(
    contributed.map(({ plugin, result }) => ({
      plugin,
      guardrails: result.guardrails,
      interceptors: result.interceptors,
    })),
  );
  // A name is claimed per family, so a host entry and a plugin's may share an id (`plugin:name`)
  // and carry different families; the claims keep one family from being held twice.
  const guardrails = new Map(host?.guardrails);
  for (const [id, entry] of plugins.guardrails)
    guardrails.set(id, { ...guardrails.get(id), ...entry });
  return {
    guardrails,
    interceptors: new Map([...(host?.interceptors ?? []), ...plugins.interceptors]),
  };
}

function memoryOf(
  memory: BureauOptions['memory'],
  contributions: PluginMemoryContributions,
): GovernedMemory | undefined {
  return typeof memory === 'function' ? memory(contributions) : memory;
}

/** The `content` of each running plugin that declares one, in load order. */
function shippedContentOf(
  records: readonly PluginRecord[],
): { readonly plugin: string; readonly content: URL }[] {
  return records.flatMap(({ entry, status }) => {
    const content = entry.descriptor.content;
    return status === 'running' && content !== undefined
      ? [{ plugin: entry.descriptor.name, content }]
      : [];
  });
}

/** Folds what the running plugins contributed into the options construction reads. */
function optionsWith<O extends ComposableOptions>(options: O, contributed: Contributed): O {
  const contributionCatalog = catalogWith(
    options.contributionCatalog,
    contributed.activities,
    contributed.validatorSources,
    contributed.scorerSources,
  );
  const agentContributions = agentContributionsWith(
    options.agentContributions,
    contributed.agentSources,
  );
  const memory = memoryOf(options.memory, {
    guardrails: {
      admission: contributed.memory.admission,
      recall: contributed.memory.recall,
      sources: contributed.memory.sources,
    },
    embedders: contributed.memory.embedders,
  });
  // A factory never reaches the rest of construction: it is replaced by what it built.
  const { memory: _given, ...rest } = options;
  // `rest` is `O` without `memory`, which comes back below as what the factory built.
  return {
    ...(rest as O),
    ...(Object.keys(contributed.agents).length === 0
      ? {}
      : { agents: { ...options.agents, ...contributed.agents } }),
    ...(contributionCatalog === undefined ? {} : { contributionCatalog }),
    ...(agentContributions === undefined ? {} : { agentContributions }),
    ...(contributed.validators.length === 0
      ? {}
      : { validators: [...(options.validators ?? []), ...contributed.validators] }),
    ...(options.hooks === undefined || contributed.actionKinds.length === 0
      ? {}
      : {
          hooks: {
            ...options.hooks,
            actionKinds: [...(options.hooks.actionKinds ?? []), ...contributed.actionKinds],
          },
        }),
    ...(contributed.formatters.length === 0
      ? {}
      : { formatters: [...(options.formatters ?? []), ...contributed.formatters] }),
    ...(options.scorers === undefined || contributed.scorers.length === 0
      ? {}
      : {
          scorers: {
            ...options.scorers,
            list: [...options.scorers.list, ...contributed.scorers],
          },
        }),
    ...(memory === undefined ? {} : { memory }),
  };
}

/**
 * `options` with a `models.catalog` factory replaced by the rows it built from the contributed
 * providers. Rows given as a list, and no `models` option, come back as they were.
 */
async function withModelCatalog<O extends ComposableOptions>(
  options: O,
  providers: readonly PluginProviderContribution[],
): Promise<O> {
  const models = options.models;
  const factory = models?.catalog;
  if (models === undefined || typeof factory !== 'function') return options;
  const contributions: PluginModelContributions = { providers: [...providers] };
  return { ...options, models: { ...models, catalog: await factory(contributions) } };
}

/** Runs `setup` and plans what it returned, or answers why the plugin does not run. */
async function setUp(
  entry: BureauPluginEntry,
  options: ComposableOptions,
  storage: Storage,
): Promise<
  | { readonly status: 'disabled' | 'skipped'; readonly problems: PluginProblem[] }
  | {
      readonly status: 'set-up';
      readonly result: PluginSetupResult;
      readonly context: PluginSetupContext;
      readonly plan: PluginContributionPlan;
      readonly redact: (message: string) => string;
      readonly gate: PluginSecretGate | undefined;
      readonly bindHost: (host: PluginHost) => void;
    }
> {
  const { descriptor } = entry;
  const settings = settingsOf(options.pluginConfiguration, descriptor.name);
  if (!isEnabled(entry, settings)) return { status: 'disabled', problems: [] };
  const configuration = configurationProblems(entry, settings);
  if ('problems' in configuration) return { status: 'skipped', problems: configuration.problems };
  const { secrets, redact } = pluginSecretsOf(entry, options.pluginSecrets);
  const keys = [...secretKeysOf(entry)];
  // Read before `setup`, so a plugin missing a secret is `needs-setup` from its first listing.
  const gate =
    keys.length === 0
      ? undefined
      : await createPluginSecretGate(descriptor.name, keys, options.pluginSecrets);
  // Everything that reads the plugin runs inside the `try`: a malformed descriptor or contribution
  // skips this plugin and never fails `createBureau`.
  try {
    const host = lateHostApi(descriptor.name);
    const context: PluginSetupContext = {
      configuration: configuration.value,
      secrets,
      storage: createPluginStorage(storage, descriptor.name),
      host: host.api,
      approvals: (tools) => createToolApprovalHooks(undefined, { tools }),
    };
    const returned: PluginSetupResult = (await descriptor.setup?.(context as never)) ?? {};
    // A malformed hook skips this plugin here, where every other malformed contribution does:
    // `createAgentContributions` reads them after every plugin's setup, outside this `try`, and
    // would fail the whole composition. It runs before the gate below wraps each hook.
    for (const interceptor of returned.interceptors ?? []) {
      assertInterceptorHooks(
        formatToolId({ namespace: descriptor.name, name: interceptor.name }),
        interceptor,
      );
    }
    // A reaction's timeout builds its delivery's lease, so a value that is not a positive safe
    // integer skips this plugin here, and never reaches `createHooks`, which would fail the Bureau.
    for (const reaction of returned.reactions ?? []) {
      // The same for its own attempt limit (COR-2183): an integer from 1 to 20, and not a value the
      // host would refuse in `createHooks`, which fails the Bureau.
      const { maxAttempts } = reaction;
      if (maxAttempts !== undefined && !isReactionMaxAttempts(maxAttempts)) {
        throw new Error(
          `The reaction "${reaction.name}" has a maxAttempts of ${String(maxAttempts)}, which is not an integer from 1 to ${REACTION_MAXIMUM_ATTEMPTS}`,
        );
      }
      const { timeoutMilliseconds } = reaction;
      if (
        timeoutMilliseconds !== undefined &&
        !(Number.isSafeInteger(timeoutMilliseconds) && timeoutMilliseconds > 0)
      ) {
        throw new Error(
          `The reaction "${reaction.name}" has a timeoutMilliseconds of ${String(timeoutMilliseconds)}, which is not a positive safe integer`,
        );
      }
    }
    // Registered now and refused while a declared secret is missing: the options that receive
    // contributions are read once, so one added later would never be seen (COR-1874).
    const result =
      gate === undefined
        ? returned
        : gatedContributions(
            returned,
            gate,
            (name) => formatToolId({ namespace: descriptor.name, name }),
            // COR-2191: a skipped memory guardrail is reported to the host's sink.
            resolveDiagnosticSink(options.onDiagnostic),
          );
    const plan = planOf(
      descriptor.name,
      descriptor.version,
      result,
      gate,
      options.agentSource?.tools,
    );
    return { status: 'set-up', result, context, plan, redact, gate, bindHost: host.bind };
  } catch (error) {
    return {
      status: 'skipped',
      problems: [{ code: 'setup-failed', message: messageOf(error, redact) }],
    };
  }
}

/**
 * COR-2009 — the code agents a disabled plugin ships, read so the agent catalog can list them
 * `unavailable` and `duplicate` can copy one. Only `setup` can say what they are, so it runs once,
 * with nothing it could change or reveal: storage confined to `plugin:<name>:` of a scratch
 * `MemoryStorage` that is dropped after, no secret (every `get` answers `undefined`), and a host
 * API that is never bound, so a call to it rejects. Only `agents` is kept; no other
 * contribution is registered, `start` never runs, and none of the agents can start a run. Only the
 * names of its tools are kept besides (COR-2236), so a file can name one before the plugin is
 * enabled. A plugin whose configuration does not parse, or whose `setup` throws, lists none: it is
 * disabled either way, and enabling it reports the failure where a running plugin's would be.
 */
async function agentsOfDisabledPlugin(
  entry: BureauPluginEntry,
  options: Pick<ComposableOptions, 'pluginConfiguration'>,
): Promise<{ agents: UnavailableCodeAgent[]; tools: string[] }> {
  const { descriptor } = entry;
  const none = { agents: [], tools: [] };
  if (descriptor.setup === undefined) return none;
  const configuration = configurationProblems(
    entry,
    settingsOf(options.pluginConfiguration, descriptor.name),
  );
  if ('problems' in configuration) return none;
  try {
    const context: PluginSetupContext = {
      configuration: configuration.value,
      secrets: { get: () => Promise.resolve(undefined) },
      storage: createPluginStorage(new MemoryStorage(), descriptor.name),
      host: lateHostApi(descriptor.name).api,
      approvals: (tools) => createToolApprovalHooks(undefined, { tools }),
    };
    const returned: PluginSetupResult = (await descriptor.setup(context as never)) ?? {};
    const message = `Plugin ${descriptor.title ?? descriptor.name} is disabled`;
    return {
      agents: (returned.agents ?? []).map(({ name, agent, visibility }) => ({
        id: formatToolId({ namespace: descriptor.name, name }),
        plugin: descriptor.name,
        agent,
        unavailable: { code: 'plugin-disabled' as const, message },
        ...(visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
      })),
      tools: (returned.tools ?? []).map(({ name }) =>
        formatToolId({ namespace: descriptor.name, name }),
      ),
    };
  } catch {
    return none;
  }
}

/**
 * The problems of a plugin whose provider names a `secretKey` the plugin did not declare, or names
 * none while the plugin declares several secrets. Which secret holds the key is never read from
 * the order of the declarations (COR-2142).
 */
function providerSecretProblems(
  entry: BureauPluginEntry,
  contributions: PluginContributions,
): PluginProblem[] {
  const declared = [...secretKeysOf(entry)];
  const problems: PluginProblem[] = [];
  for (const provider of contributions.providers ?? []) {
    if (provider.secretKey !== undefined) {
      if (!declared.includes(provider.secretKey)) {
        problems.push({
          code: 'provider-secret-unknown',
          provider: provider.name,
          key: provider.secretKey,
        });
      }
    } else if (declared.length > 1) {
      problems.push({
        code: 'provider-secret-ambiguous',
        provider: provider.name,
        secrets: declared,
      });
    }
  }
  return problems;
}

/**
 * The `formatter-foreign-kind` and `formatter-unknown-kind` problems of a plugin whose formatters
 * list a kind it may not format: only the publisher formats its own kinds (COR-2101, COR-2225). A
 * kind is fine when the core catalog or this plugin's own `events` publish it, so a formatter
 * never waits on an event that never fires. A kind another plugin declared names that owner; any
 * other kind is unknown. `declaredBy` holds the kinds of the plugins set up before this one.
 */
function formatterKindProblems(
  plugin: string,
  contributions: PluginContributions,
  declaredBy: ReadonlyMap<string, string>,
): PluginProblem[] {
  const own = (contributions.events ?? []).map((event) =>
    formatToolId({ namespace: plugin, name: event.name }),
  );
  const problems: PluginProblem[] = [];
  for (const formatter of contributions.formatters ?? []) {
    for (const kind of formatter.eventKinds) {
      if (isPublishedEventKind(kind, own)) continue;
      const owner = declaredBy.get(kind);
      problems.push(
        owner === undefined
          ? { code: 'formatter-unknown-kind', formatter: formatter.name, kind }
          : { code: 'formatter-foreign-kind', formatter: formatter.name, kind, owner },
      );
    }
  }
  return problems;
}

/**
 * The `event-payload-content` problems of a plugin whose declared event has a payload field that
 * could carry content (COR-2223): an event's payload holds identifiers, statuses and counts only.
 */
function eventPayloadProblems(
  contributions: PluginContributions,
  redact: (message: string) => string,
): PluginProblem[] {
  try {
    return (contributions.events ?? []).flatMap((declaration) => {
      const { fields, budgetExhausted } = judgeEventPayload(declaration.payload);
      return fields.map((field): PluginProblem => ({
        code: 'event-payload-content',
        event: declaration.name,
        field,
        ...(budgetExhausted
          ? {
              message: redact(
                `the payload is too large to check: the host read ${EVENT_PAYLOAD_NODE_BUDGET} schemas and ran out of budget at this field; no content was found there`,
              ),
            }
          : {}),
      }));
    });
  } catch (error) {
    // A schema that throws when read (a getter that fails) skips its plugin; it never rejects the host.
    return [
      {
        code: 'setup-failed',
        message: `setup returned an event whose payload could not be read: ${messageOf(error, redact)}`,
      },
    ];
  }
}

/**
 * The `activity-field-missing` problems of a plugin whose activity has no title or no input schema
 * (D7), the two fields the workflow editor lists an activity by.
 */
function activityFieldProblems(contributions: PluginContributions): PluginProblem[] {
  const problems: PluginProblem[] = [];
  for (const activity of contributions.activities ?? []) {
    const title: unknown = activity.title;
    if (typeof title !== 'string' || title.trim() === '') {
      problems.push({ code: 'activity-field-missing', activity: activity.name, field: 'title' });
    }
    if ((activity.inputSchema as unknown) === undefined) {
      problems.push({
        code: 'activity-field-missing',
        activity: activity.name,
        field: 'inputSchema',
      });
    }
  }
  return problems;
}

/**
 * The `workflow-field-missing` problems of a plugin whose code workflow has no title or no input
 * schema (D7), the two fields the workflow list and the start check need.
 */
function workflowFieldProblems(contributions: PluginContributions): PluginProblem[] {
  const problems: PluginProblem[] = [];
  for (const item of contributions.workflows ?? []) {
    const title: unknown = item.title;
    if (typeof title !== 'string' || title.trim() === '') {
      problems.push({ code: 'workflow-field-missing', workflow: item.name, field: 'title' });
    }
    if ((item.inputSchema as unknown) === undefined) {
      problems.push({ code: 'workflow-field-missing', workflow: item.name, field: 'inputSchema' });
    }
  }
  return problems;
}

/** `given` with every caller-owned collection composition reads after an await copied now. */
function snapshotOf<O extends ComposableOptions>(given: O): O {
  const {
    agents,
    validators,
    formatters,
    decisions,
    hooks,
    scorers,
    plugins,
    pluginConfiguration,
  } = given;
  return {
    ...given,
    ...(plugins === undefined ? {} : { plugins: [...plugins] }),
    // Each plugin's settings are read when its turn comes, after earlier plugins' setups awaited.
    ...(pluginConfiguration === undefined
      ? {}
      : {
          pluginConfiguration: Object.fromEntries(
            Object.entries(pluginConfiguration).map(([name, settings]) => [name, { ...settings }]),
          ),
        }),
    ...(agents === undefined ? {} : { agents: { ...agents } }),
    ...(validators === undefined ? {} : { validators: [...validators] }),
    ...(formatters === undefined ? {} : { formatters: [...formatters] }),
    ...(decisions?.models === undefined
      ? {}
      : { decisions: { ...decisions, models: { ...decisions.models } } }),
    ...(hooks?.actionKinds === undefined
      ? {}
      : { hooks: { ...hooks, actionKinds: [...hooks.actionKinds] } }),
    ...(scorers === undefined ? {} : { scorers: { ...scorers, list: [...scorers.list] } }),
  };
}

/**
 * Loads `options.plugins` and folds what they contribute into the options. With no plugins the
 * options come back as given, except that a `memory` factory is called with nothing contributed.
 */
export async function composePlugins<O extends ComposableOptions>(
  given: O,
): Promise<ComposedPlugins<O>> {
  // The caller's objects are read before the first await: a caller that mutates them after
  // calling `createBureau` must not change what this Bureau composes.
  const options = snapshotOf(given);
  const contributed = new Contributed();
  const records: PluginRecord[] = [];
  const unavailableAgents: UnavailableCodeAgent[] = [];
  const unavailableTools: string[] = [];
  const claims = heldByHost(options);
  // Each kind a running plugin declares, to its plugin, so a later plugin's formatter is refused it.
  const declaredBy = new Map<string, string>();
  const storage = options.storage ?? new MemoryStorage();
  // The hooks are checked once every plugin has composed, against every kind `declaredBy` then
  // holds, so the load order never decides whether a hook may list another plugin's kind.
  const hooksToCheck: Array<{
    readonly index: number;
    readonly entry: BureauPluginEntry;
    readonly result: PluginSetupResult;
  }> = [];
  for (const entry of pluginLoadOrder(options.plugins ?? [])) {
    const party: PluginClashParty = { source: entry.source, location: entry.location };
    const record = (
      status: PluginRecord['status'],
      problems: readonly PluginProblem[],
      extra: Partial<PluginRecord> = {},
    ) => records.push({ entry, status, problems, contributions: [], ...extra });
    const nameHolder = claims.holder({ space: 'plugin', name: entry.descriptor.name });
    if (nameHolder !== undefined) {
      record('skipped', [
        { code: 'name-clash', name: entry.descriptor.name, first: nameHolder, second: party },
      ]);
      continue;
    }
    claims.hold({ space: 'plugin', name: entry.descriptor.name }, party);
    const outcome = await setUp(entry, options, storage);
    if (outcome.status === 'disabled') {
      const disabled = await agentsOfDisabledPlugin(entry, options);
      unavailableAgents.push(...disabled.agents);
      unavailableTools.push(...disabled.tools);
    }
    if (outcome.status !== 'set-up') {
      record(outcome.status, outcome.problems);
      continue;
    }
    const refusals = [
      ...activityFieldProblems(outcome.result),
      ...workflowFieldProblems(outcome.result),
      ...formatterKindProblems(entry.descriptor.name, outcome.result, declaredBy),
      ...eventPayloadProblems(outcome.result, outcome.redact),
      ...providerSecretProblems(entry, outcome.result),
    ];
    if (refusals.length > 0) {
      record('skipped', refusals);
      continue;
    }
    const { plan } = outcome;
    const providers = providersOf(entry, outcome.context.configuration, outcome.result);
    const checked =
      providers.length === 0
        ? []
        : ((await options.models?.checkProviders?.({
            plugin: entry.descriptor.name,
            configuration: outcome.context.configuration,
            providers,
          })) ?? []);
    if (checked.length > 0) {
      record(
        'skipped',
        checked.map(({ field, message }) => ({ code: 'configuration-invalid', field, message })),
      );
      continue;
    }
    const clashes = claims.clashesOf(plan.claims, party);
    if (clashes.length > 0) {
      record('skipped', clashes);
      continue;
    }
    for (const claim of plan.claims) claims.hold(claim, party);
    for (const { name } of outcome.result.events ?? []) {
      declaredBy.set(
        formatToolId({ namespace: entry.descriptor.name, name }),
        entry.descriptor.name,
      );
    }
    contributed.add(
      entry.descriptor.name,
      entry.descriptor.version,
      outcome.result,
      providers,
      plan.tools,
      outcome.gate,
    );
    hooksToCheck.push({ index: records.length, entry, result: outcome.result });
    record('running', providerEmptyProblems(outcome.result, providers), {
      contributions: plan.listings.filter(({ kind }) => registersKind(kind, options)),
      setup: {
        result: outcome.result,
        context: outcome.context,
        redact: outcome.redact,
        bindHost: outcome.bindHost,
      },
      ...(outcome.gate === undefined ? {} : { gate: outcome.gate }),
    });
  }
  const declaredKinds = [...declaredBy.keys()];
  for (const { index, entry, result } of hooksToCheck) {
    const pluginHooks = declaredHooksOf(entry.descriptor, result, declaredKinds);
    const running = records[index];
    if (running === undefined) continue;
    records[index] = {
      ...running,
      problems: [...running.problems, ...pluginHooks.problems],
      ...(pluginHooks.hooks.length === 0 ? {} : { hooks: pluginHooks.hooks }),
    };
  }
  // A plugin that loaded before the owner of a kind its formatter lists had no owner to name yet, so
  // it was skipped as `formatter-unknown-kind`; now every owner is known, name it (COR-2225).
  for (const [index, record] of records.entries()) {
    if (record.status !== 'skipped') continue;
    const problems = record.problems.map((problem): PluginProblem => {
      if (problem.code !== 'formatter-unknown-kind') return problem;
      const owner = declaredBy.get(problem.kind);
      if (owner === undefined) return problem;
      const { formatter, kind } = problem;
      return { code: 'formatter-foreign-kind', formatter, kind, owner };
    });
    records[index] = { ...record, problems };
  }
  const gates = records.flatMap(({ gate }) => (gate === undefined ? [] : [gate]));
  return {
    options: await withModelCatalog(optionsWith(options, contributed), contributed.providers),
    tools: contributed.tools,
    terminalReviewReleases: contributed.terminalReviewReleases,
    records,
    shippedContent: shippedContentOf(records),
    unavailableAgents,
    unavailableTools,
    agentDetails: contributed.agentDetails,
    storage,
    watchSecrets: () => {
      const stops = gates.map((gate) => gate.watch());
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}
