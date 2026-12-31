/**
 * COR-1879 — the plugin options of `createBureau` and the shapes `bureau.plugins.list()` reports.
 *
 * @module plugin-types
 */

import type { ContributedEmbedder, GovernedMemory } from '@lostgradient/memory';
import type { BackendDescriptor, ProviderDefinition } from '@lostgradient/operative/provider-kit';
import type { PluginDescriptor, PluginPanel } from '@lostgradient/interborough-plugin';
import type { InputDetector } from 'armorer';
import type { z } from 'zod';

import type { BureauEventField } from '../bureau-event-catalog.ts';
import type { PluginProblemCode } from './plugin-problem-codes.ts';

/**
 * Where a plugin was loaded from: a workspace package the host lists, Bungalow's `plugins/` folder,
 * or `built-in`, which Bureau supplies itself (COR-1890: the `bureau` plugin) and a host never gives it.
 */
export type PluginLoadSource = 'package' | 'folder' | 'built-in';

/** One plugin the host offers `createBureau`. */
export interface BureauPluginEntry {
  /** The plugin's descriptor, as `definePlugin` returned it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each plugin declares its own configuration schema.
  readonly descriptor: PluginDescriptor<z.ZodType<any>>;
  /**
   * Where it was loaded from. Built-in plugins load first, then package plugins in the order given,
   * then folder plugins by folder name. A host's `plugins` never holds a `built-in` entry.
   */
  readonly source: PluginLoadSource;
  /** The package name, or the plugin's folder; a folder plugin's last path segment orders it. */
  readonly location: string;
  /**
   * Set by a host that loads the plugin from a source tree it is developing (COR-1881): the
   * folder's absolute path. The listing then carries a `development-source` problem; the plugin's
   * status is whatever its own standing is.
   */
  readonly developmentPath?: string;
}

/** The owner's choices for one plugin, persisted under `plugins.<name>` in Bungalow's configuration. */
export interface BureauPluginSettings {
  /** Whether the plugin runs; absent takes the descriptor's `enabled`, itself `true` by default. */
  readonly enabled?: boolean | undefined;
  /** The value the plugin's `configuration` schema parses; absent parses `{}`. */
  readonly configuration?: unknown;
}

/** Reads the deployment's secrets. Values are read when asked for, never held. */
export interface BureauPluginSecrets {
  /** The secret's value, or `undefined` when it is not set. */
  get(key: string): Promise<string | undefined>;
  /** Calls `listener` whenever `key` is saved or removed; returns the function that stops it. */
  watch(key: string, listener: () => void): () => void;
}

/** One model provider a running plugin contributed, with the catalog rows of its models. */
export interface PluginProviderContribution {
  /** The plugin that contributed it. */
  readonly plugin: string;
  /** The provider definition the host resolves a generate through. */
  readonly definition: ProviderDefinition;
  /** The validated plugin configuration handed to every provider factory. */
  readonly configuration: unknown;
  /** The catalog rows of its models; each row's `provider` is `definition.name`. */
  readonly rows: readonly BackendDescriptor[];
  /**
   * The declared secret that holds its API key: the provider's `secretKey`, else the plugin's one
   * declared secret. `undefined` when the plugin declares none, which makes the provider keyless.
   */
  readonly secretKey: string | undefined;
}

/** What plugins contribute to the model catalog, for a `models.catalog` factory to build rows from. */
export interface PluginModelContributions {
  /** Every provider contributed by a `running` or `needs-setup` plugin, in load order. */
  readonly providers: readonly PluginProviderContribution[];
}

/** One memory guardrail a plugin contributed, as a host folds it into its memory policy revision. */
export interface PluginMemoryGuardrailSource {
  /** `plugin:memory/name`, the identity the guardrail is recorded under. */
  readonly id: string;
  /** The plugin that contributed it. */
  readonly plugin: string;
  /** The version of that plugin. */
  readonly version: string;
  /** The gates it runs at. */
  readonly gates: readonly ('admission' | 'recall')[];
}

/** What plugins contribute to governed memory, for a `memory` factory to build with. */
export interface PluginMemoryContributions {
  /**
   * The `guardrails.memory` detectors of the running plugins, in load order, split by the gates
   * each declares (both when it declares none): `admission` run after the default poisoning
   * detector on every write, and `recall` run after it on every recalled record.
   */
  readonly guardrails: {
    /** The detectors that run on admission. */
    readonly admission: readonly InputDetector[];
    /** The detectors that run on recall. */
    readonly recall: readonly InputDetector[];
    /**
     * One entry per contributed detector, in load order (COR-2192): who contributed it, at which
     * version, and the gates it runs at, so the host can fold the set into its policy revision.
     * `id` is the namespaced identity both gates' wrappers carry, and `gates` is canonical: it
     * lists `admission` before `recall`, and both for a detector that declared none.
     */
    readonly sources: readonly PluginMemoryGuardrailSource[];
  };
  /** Embedders a `memory.embedder` setting can name, by `plugin:name`. */
  readonly embedders: readonly ContributedEmbedder[];
}

/** Builds governed memory once plugin setup has run, with what the plugins contribute to it. */
export type BureauMemoryFactory = (contributions: PluginMemoryContributions) => GovernedMemory;

/** What a plugin is now. */
export type PluginStatus = 'running' | 'needs-setup' | 'disabled' | 'skipped';

/** One side of a name clash: who holds, or wanted, the name. `built-in` is anything that is not a plugin. */
export interface PluginClashParty {
  /** `package`, `folder` or `built-in` for a plugin, `built-in` also for a name the host's own options hold. */
  readonly source: PluginLoadSource;
  /** The plugin's package or folder, or `host` for a name the host's own options hold. */
  readonly location: string;
}

/** Something wrong with a plugin, by `code`; its codes are exactly `PLUGIN_PROBLEM_CODES`. */
export type PluginProblem =
  | {
      /**
       * A secret the plugin declared is not set. The plugin is `needs-setup`: its contributions are
       * registered but refuse to run until the secret is saved, which needs no restart.
       */
      readonly code: 'secret-missing';
      /** The declared secret key. */
      readonly key: string;
      /**
       * The contributions that wait for it, by their listed ids: every one the plugin registered,
       * because a secret declaration does not say which contribution uses it.
       */
      readonly contributions: readonly string[];
    }
  | {
      /**
       * A file the plugin ships names a contribution that is not loaded. The file is `invalid`;
       * the plugin keeps `running`.
       */
      readonly code: 'reference-unresolved';
      /** The file, by the identifier the catalog lists it under (`plugin:name`). */
      readonly file: string;
      /** The id the file names that nothing loaded holds. */
      readonly id: string;
    }
  | {
      /**
       * Work recorded against a version of one of the plugin's contributions that is not loaded
       * was found when this Bureau started. It is never resumed on another version: a pending tool
       * approval is dropped, and a workflow instance is cancelled with `unresumable`.
       */
      readonly code: 'pinned-version-unavailable';
      /** The contribution, `plugin:name`, without a version. */
      readonly id: string;
      /** The version the work recorded. */
      readonly version: string;
      /** How many runs waited on that version. */
      readonly waitingRuns: number;
    }
  | {
      /** The configuration does not parse; the plugin is `skipped` and the host starts. */
      readonly code: 'configuration-invalid';
      /** The dotted path of the field the schema refused; empty for the configuration as a whole. */
      readonly field: string;
      /** The schema's message. */
      readonly message: string;
    }
  | {
      /** A name the plugin claims is already held; the first holder keeps it and this plugin is `skipped`. */
      readonly code: 'name-clash';
      /** The plugin name, contribution id (`plugin:name`) or event kind both claim. */
      readonly name: string;
      /** Who holds it. */
      readonly first: PluginClashParty;
      /** Who was refused it. */
      readonly second: PluginClashParty;
    }
  | {
      /**
       * An activity has no `title` or no `inputSchema` (D7), which the workflow editor needs to list
       * it; the plugin is `skipped` and the host starts.
       */
      readonly code: 'activity-field-missing';
      /** The activity's name within the plugin. */
      readonly activity: string;
      /** The field that is missing: `title` or `inputSchema`. */
      readonly field: 'title' | 'inputSchema';
    }
  | {
      /**
       * A code workflow has no `title` or no `inputSchema` (D7), which the workflow list and the
       * start check need; the plugin is `skipped` and the host starts.
       */
      readonly code: 'workflow-field-missing';
      /** The workflow's name within the plugin. */
      readonly workflow: string;
      /** The field that is missing: `title` or `inputSchema`. */
      readonly field: 'title' | 'inputSchema';
    }
  | {
      /**
       * A formatter lists an event kind no Bureau publishes: not in `BUREAU_EVENT_CATALOG` and not
       * declared in the plugin's own `events`, so it would never format anything; the plugin is
       * `skipped` and the host starts.
       */
      readonly code: 'formatter-unknown-kind';
      /** The formatter's name within the plugin. */
      readonly formatter: string;
      /** The kind no event carries. */
      readonly kind: string;
    }
  | {
      /**
       * A formatter lists a kind another plugin declares: only the publisher formats its own
       * kinds (COR-2225). The plugin is `skipped` and the host starts.
       */
      readonly code: 'formatter-foreign-kind';
      /** The formatter's name within the plugin. */
      readonly formatter: string;
      /** The kind the other plugin declares. */
      readonly kind: string;
      /** The plugin that declares it. */
      readonly owner: string;
    }
  | {
      /**
       * A declared event's payload has a field that could carry content (COR-2223): a string not
       * marked `.meta({ identifier: true })` and not a `z.enum`, or any other value that lets free
       * text through. A payload holds identifiers, statuses and counts only; the plugin is
       * `skipped` and the host starts.
       */
      readonly code: 'event-payload-content';
      /** The event's name within the plugin. */
      readonly event: string;
      /** The dotted path of the field, `*` for an object that accepts any other key. */
      readonly field: string;
      /**
       * Present only when the host ran out of its schema budget before it finished the payload:
       * `field` is where the count ran out, and the message says no content was found there.
       */
      readonly message?: string;
    }
  | {
      /**
       * A provider's `secretKey` is not one of the secrets the plugin declared, so the key it names
       * could never be saved; the plugin is `skipped` and the host starts.
       */
      readonly code: 'provider-secret-unknown';
      /** The provider's name within the plugin. */
      readonly provider: string;
      /** The `secretKey` the plugin did not declare. */
      readonly key: string;
    }
  | {
      /**
       * A provider names no `secretKey` and its plugin declares several secrets, so which one holds
       * the API key is not said; the plugin is `skipped` and the host starts.
       */
      readonly code: 'provider-secret-ambiguous';
      /** The provider's name within the plugin. */
      readonly provider: string;
      /** The secrets the plugin declared, one of which is the provider's `secretKey`. */
      readonly secrets: readonly string[];
    }
  | {
      /**
       * A provider names no `rows` and its name is one Operative's static catalog has no rows
       * for, so it contributes no model to the catalog. The plugin stays `running` with its other
       * contributions; the host starts.
       */
      readonly code: 'provider-empty';
      /** The provider's name within the plugin. */
      readonly provider: string;
    }
  | {
      /**
       * `setup` threw or rejected, or returned a contribution that cannot be registered (a name
       * outside the plugin name grammar, a tool that cannot be rebuilt, an embedder without a
       * positive integer dimension); the plugin is `skipped` and the host starts.
       */
      readonly code: 'setup-failed';
      /** The error's message, with every secret value the plugin was handed removed. */
      readonly message: string;
    }
  | {
      /**
       * The host loaded this plugin from a source tree under development, not from an installed
       * package or Bungalow's `plugins/` folder (COR-1881). The plugin runs; the problem tells the
       * owner it is a work in progress. Set by the host, never by composition.
       */
      readonly code: 'development-source';
      /** The folder the plugin was loaded from. */
      readonly path: string;
    }
  | {
      /**
       * The host refused to load the plugin because it declares a secret it cannot honor: a key the
       * host keeps for itself, or one Bungalow cannot store. The plugin is `skipped` and the host
       * starts (COR-1881). Set by the host, never by composition.
       */
      readonly code: 'secret-refused';
      /** The declared key. */
      readonly key: string;
      /** Why it is refused, naming the key and never a value. */
      readonly message: string;
    }
  | {
      /**
       * The host could not load the plugin's code from its folder, such as an import of a package
       * that is not installed (the message names the specifier) or a `plugin.ts` with no plugin as
       * its default export. The plugin is `skipped` and the host starts (COR-1881). Set by the
       * host, never by composition.
       */
      readonly code: 'load-failed';
      /** The failure's message, naming the folder and, for a failed import, the specifier. */
      readonly message: string;
    }
  | {
      /**
       * The host could not build the page of a panel the plugin contributed, such as an entry
       * that does not exist or does not compile. The plugin stays `running` with its other
       * contributions; the app is not listed or served, and the host starts. Reported by the host
       * through {@link BureauPlugins.reportPanelFailure} once it has tried to build the app.
       */
      readonly code: 'panel-failed';
      /** The app's name. */
      readonly app: string;
      /** The build failure's message, with every secret value the plugin was handed removed. */
      readonly message: string;
    }
  | {
      /**
       * The host served a panel's page under a URI it served before, with a different
       * `contentDigest` (COR-2210). The page is still served: a URI names a contract, and bytes
       * that changed under it are worth a person's attention, not a refusal. Reported by the host
       * through {@link BureauPlugins.reportPanelChange} once it has built the app.
       */
      readonly code: 'panel-changed';
      /** The app's name. */
      readonly app: string;
      /** The app's `ui://` resource URI. */
      readonly uri: string;
      /** The `contentDigest` the host served under `uri` on an earlier start. */
      readonly previousDigest: string;
      /** The `contentDigest` the host serves under `uri` now. */
      readonly contentDigest: string;
    }
  | {
      /**
       * A hook the plugin declares (COR-2180) was skipped alone: it names a reaction the plugin does
       * not contribute, lists an event kind that is not published, repeats a name, or was refused
       * when it was reconciled. The plugin and its other hooks load. It names the hook and the
       * field, never the reason in words.
       */
      readonly code: 'hook-invalid';
      /** The hook's name, cut to 100 characters; empty when it has none. */
      readonly hook: string;
      /** The field the hook was refused at. */
      readonly path: HookInvalidPath;
    }
  | {
      /** `start` threw or rejected; the plugin's contributions stay registered. */
      readonly code: 'start-failed';
      /** The error's message, with every secret value the plugin was handed removed. */
      readonly message: string;
    }
  | {
      /**
       * The listener of a workflow file whose trigger is one of the plugin's kinds failed: its
       * `start` threw, or its kind refused the file's configuration (COR-2165). One problem per
       * failed workflow, removed once its listener is not failed or its file is gone. The plugin
       * stays `running`. Set by the host's workflow runtime, never by composition.
       */
      readonly code: 'trigger-failed';
      /** The identifier of the workflow file. */
      readonly workflow: string;
      /** The failure's message, with every secret value the plugin was handed removed. */
      readonly message: string;
    };

/**
 * The field a `hook-invalid` problem names. A hook that is not an object is reported at `name`;
 * `declaration` is a reconcile refusal that names no field of the hook (`reconcile-plugin-hooks.ts`).
 */
export type HookInvalidPath =
  'name' | 'reaction' | 'events' | 'configuration' | 'scope' | 'declaration';

/** Fails to compile when `PluginProblem` and `PLUGIN_PROBLEM_CODES` disagree on the codes. */
export type PluginProblemCodesAgree = AssertTrue<
  [PluginProblem['code']] extends [PluginProblemCode]
    ? [PluginProblemCode] extends [PluginProblem['code']]
      ? true
      : false
    : false
>;

type AssertTrue<T extends true> = T;

/**
 * A kind of contribution, as the listing names it. A guardrail of the `input` or `output` family
 * lists as `guardrail`, and one of the `memory` family as `memory-detector`.
 */
export type PluginContributionKind =
  | 'tool'
  | 'activity'
  | 'trigger'
  | 'validator'
  | 'guardrail'
  | 'interceptor'
  | 'reaction'
  | 'provider'
  | 'embedder'
  | 'memory-detector'
  | 'scorer'
  | 'panel'
  | 'formatter'
  | 'agent'
  | 'workflow';

/** One contribution a running plugin registered, as composition records it. */
export interface PluginContribution {
  /** Its kind. */
  readonly kind: PluginContributionKind;
  /** `plugin:name`, as a file names it; a tool's id carries its version, `plugin:name@version`. */
  readonly id: string;
  /**
   * The contribution's name as a person reads it, such as `Search the web`: a tool's
   * `metadata.title`. Left out when the contribution has none, so a client words it from `id`.
   */
  readonly title?: string;
}

/**
 * What names one contribution now, counted afresh on every `plugins.list()`. A tool is matched
 * without its version, since a file names `plugin:name`.
 */
export interface PluginContributionReferences {
  /**
   * The agents whose definition names it, ready or not: a tool in a file's or a code agent's `tools`, a
   * guardrail in a file's `guardrails`, an interceptor in a file's `interceptors`. No other kind is named
   * by an agent, so it counts none.
   */
  readonly agents: number;
  /**
   * The agent schedules, paused or active, whose agent is this contribution (a code agent) or one
   * of the agents counted in `agents`. None without a durable engine.
   */
  readonly schedules: number;
  /**
   * The runs with a pending review (`bureau.reviews.list()`) that is an approval of this tool, or
   * whose agent is this contribution (a code agent) or one of the agents counted in `agents`.
   */
  readonly waitingRuns: number;
}

/** One contribution a running plugin registered, with what names it now. */
export interface PluginContributionListing extends PluginContribution {
  /** What names it now. */
  readonly references: PluginContributionReferences;
}

/** What `plugins.list()` reports of a descriptor: never its schema, its functions or a secret's value. */
export interface PluginDescriptorListing {
  /** The plugin's name. */
  readonly name: string;
  /** The plugin's name as a person reads it: its descriptor's `title`, or `name` when it has none. */
  readonly title: string;
  /** The plugin's version. */
  readonly version: string;
  /** What the plugin does. */
  readonly description: string;
  /** Whether the owner cannot disable it. */
  readonly required: boolean;
  /** Whether it runs before the owner has chosen. */
  readonly enabledByDefault: boolean;
  /** The secret keys it declares, and whether the host generates each. */
  readonly secrets: readonly { readonly key: string; readonly generated: boolean }[];
}

/** One plugin as `plugins.list()` reports it. */
export interface PluginListing {
  /** Its descriptor. */
  readonly descriptor: PluginDescriptorListing;
  /** Where it was loaded from. */
  readonly source: PluginLoadSource;
  /** Its package or folder. */
  readonly location: string;
  /** What it is now. */
  readonly status: PluginStatus;
  /** What is wrong with it, empty when nothing is. */
  readonly problems: readonly PluginProblem[];
  /**
   * What it registered; empty unless it is `running` or `needs-setup`. A contribution whose option the host did not
   * give (`hooks` for a hook action kind, `scorers` for a scorer, a `memory` factory for an
   * embedder or memory guardrail) is not registered, and is not listed.
   */
  readonly contributions: readonly PluginContributionListing[];
}

/**
 * A trigger kind a running plugin contributes, as a client that edits workflow files needs it: the
 * name a file's `trigger.kind` uses, what it listens for, and the fields its configuration takes
 * (COR-1893). Carries no function.
 */
export interface PluginTriggerListing {
  /** The contributing plugin's name. */
  readonly plugin: string;
  /** `plugin:name`, the `kind` a workflow file's trigger names. */
  readonly id: string;
  /** What the trigger listens for. */
  readonly description: string;
  /** The version the listener runs at, the kind's own else its plugin's; a change restarts it. */
  readonly version: string;
  /**
   * Whether the kind defines `receive` (COR-2168), so a file whose trigger is one takes requests at
   * `/triggers/<workflow-id>`; a client shows that address (COR-2171).
   */
  readonly receives: boolean;
  /**
   * The kind's configuration schema as JSON Schema (the fields a trigger holds besides `kind`), or
   * `null` when the schema cannot be written as one.
   */
  readonly configuration: Readonly<Record<string, unknown>> | null;
}

/**
 * A hook action kind a running plugin contributes, with the hooks subsystem on (COR-1893): the
 * `plugin` and `kind` an action `{ type: 'plugin' }` names, what it does, and the fields its
 * configuration takes. Carries no function.
 */
export interface PluginReactionListing {
  /** The contributing plugin's name. */
  readonly plugin: string;
  /** The kind's name within the plugin. */
  readonly kind: string;
  /** What the action does. */
  readonly description: string;
  /** The version a delivery pins: the kind's own, else its plugin's. */
  readonly version: string;
  /**
   * Whether the kind has a `dryRun` (COR-2183), which `hooks.test` calls instead of `run`: a hook of
   * a kind without one cannot be tested.
   */
  readonly dryRun: boolean;
  /**
   * Whether the kind can run now (COR-2181): `needs-setup` while a secret its plugin declared is
   * missing, which is when a hook of it waits instead of running, and `available` otherwise. Read
   * when the list is asked for, so a secret saved since is seen without a restart.
   */
  readonly availability: 'available' | 'needs-setup';
  /** The kind's configuration schema as JSON Schema, or `null` when it cannot be written as one. */
  readonly configuration: Readonly<Record<string, unknown>> | null;
}

/**
 * An event kind a running plugin declares (COR-2223), as `bureau.events.catalog` lists it: the
 * kind `<plugin>:<name>`, what it means, and the fields of its payload. Carries no function.
 */
export interface PluginEventListing {
  /** The declaring plugin's name. */
  readonly plugin: string;
  /** The kind, `<plugin>:<name>`. */
  readonly kind: string;
  /** What the event means and when the plugin publishes it. */
  readonly description: string;
  /** The version an identity records: the declaration's own, else its plugin's. */
  readonly version: string;
  /** The fields of the payload, in the order the plugin declares them. */
  readonly payload: readonly BureauEventField[];
}

/**
 * One guardrail installed in the Bureau (COR-2118), as `bureau.guardrails.list` shows it: what an
 * agent file can choose, and the memory guardrails no file chooses. A name is claimed per family,
 * so one `id` may list once for each family it serves. Carries no function.
 */
export interface GuardrailListing {
  /** `plugin:name`, the id an agent file's `guardrails` lists it by; an owner's guardrail's is its file's stem. */
  readonly id: string;
  /** What it guards: `input`, `output`, `tools` (tool calls) or `memory`, which no file can choose. */
  readonly family: 'input' | 'output' | 'tools' | 'memory';
  /** What the guardrail guards, in a sentence. */
  readonly description: string;
  /** Whether an agent file can configure it: it is a factory, which takes `{ id, configuration }`. */
  readonly configurable: boolean;
  /**
   * The fields its configuration takes, as JSON Schema, with the defaults a field the agent leaves
   * out takes; `null` when it takes none, or when the schema cannot be written as one.
   */
  readonly configuration: Readonly<Record<string, unknown>> | null;
  /**
   * Who installed it: a running plugin, the host through `BureauOptions.agentContributions`, or the
   * owner, as a file in the Bungalow's `guardrails` folder (COR-2120).
   */
  readonly source: 'plugin' | 'host' | 'bungalow';
  /** The contributing plugin's name, the first half of `id`; `null` for an owner's guardrail, which no plugin holds. */
  readonly plugin: string | null;
}

/** A model provider a running plugin contributes, without exposing executable code or values. */
export interface PluginProviderListing {
  readonly plugin: string;
  readonly name: string;
  readonly configuration: Readonly<Record<string, unknown>> | null;
}

/** `bureau.plugins`: the plugins the Bureau was given, in load order. */
export interface BureauPlugins {
  /**
   * Every plugin, in load order, as it stands now. Each contribution's `references` are counted
   * on every call from the agents, schedules and pending reviews as they stand, never cached.
   */
  list(): Promise<readonly PluginListing[]>;
  /**
   * The names of the plugins whose contributions are registered (`running` or `needs-setup` in
   * the listing), in load order. Fixed once the Bureau is built, and read without counting
   * anything, for a caller that needs only the names.
   */
  registered(): readonly string[];
  /**
   * The panels of the running plugins, in load order, each with the plugin that contributed it.
   * Fixed once the Bureau is built: Bureau serves none of them, so a host builds and serves the
   * pages from this list.
   */
  panels(): readonly {
    /** The contributing plugin's name. */
    readonly plugin: string;
    /** The contributing plugin's version. */
    readonly version: string;
    /** The app as the plugin declared it. */
    readonly app: PluginPanel;
  }[];
  /**
   * Records that the host could not build the page of `plugin`'s panel `app`: the plugin lists
   * a `panel-failed` problem with `message` (secrets removed), and {@link panels} stops
   * listing the app. The plugin keeps its status. Names no running plugin or app, and repeats, are
   * ignored.
   */
  reportPanelFailure(plugin: string, app: string, message: string): void;
  /**
   * Records that the host served `plugin`'s panel `app` under `uri` with `contentDigest` where an
   * earlier start served `previousDigest` (COR-2210): the plugin lists a `panel-changed` problem
   * carrying both digests. The app is still listed and served, and the plugin keeps its status.
   * Names no running plugin or app, and repeats, are ignored.
   */
  reportPanelChange(
    plugin: string,
    app: string,
    uri: string,
    previousDigest: string,
    contentDigest: string,
  ): void;
  /**
   * The trigger kinds of the running plugins, in load order: what a workflow file's trigger can
   * name besides `schedule` and `signal`. Fixed once the Bureau is built.
   */
  triggers(): readonly PluginTriggerListing[];
  /**
   * The hook action kinds of the running plugins, in load order: what a hook's action
   * `{ type: 'plugin' }` can name. Empty when the Bureau composes no hooks. Fixed once the Bureau
   * is built.
   */
  reactions(): readonly PluginReactionListing[];
  /**
   * The event kinds the running plugins declare (COR-2223), in load order: each `<plugin>:<name>`
   * with the fields of its payload. Fixed once the Bureau is built.
   */
  events(): readonly PluginEventListing[];
  /**
   * Every installed guardrail (COR-2118): the host's (`BureauOptions.agentContributions`), then
   * the running plugins' in load order, each family of a plugin's in the order input, output,
   * tools, memory. A host's memory guardrails live inside its own memory and are not listed. Fixed
   * once the Bureau is built.
   */
  guardrails(): readonly GuardrailListing[];
  /** The model providers of running plugins, with the plugin configuration schema only. */
  providers(): readonly PluginProviderListing[];
  /** Settles once every running plugin's `start` has settled. Never rejects. */
  ready(): Promise<void>;
}
