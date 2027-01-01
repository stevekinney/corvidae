/**
 * What a person may change on a code agent, checked against the deployment (COR-2009, COR-2228).
 *
 * A code agent is one the catalog runs: a built-in agent the host itself defines, or the agent of
 * a running plugin (`plugin:name`). An agent file keeps its own history, and a plugin's content
 * agent is a read-only file, so only a code agent takes overrides, and only one that resolves its
 * run options, because that is what an override is applied to. {@link createCodeAgentOverrides} is
 * the catalog's `overrides` member: it decides which agents those are, checks a save the way an
 * agent file's frontmatter is checked (the tools must be ones the deployment holds, each Asks
 * entry must name an allowed tool, each model must be in the model catalog and allowed by the
 * model policy, each guardrail is listed once and configured as its schema allows, and each
 * interceptor is listed once and is one a plugin contributes), and leaves the versions to
 * `agent-override-store.ts`.
 *
 * @module code-agent-overrides
 */

import type { BackendDescriptor } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import {
  createDefinitionEditorStore,
  type DefinitionEditor,
  type DefinitionEditorStore,
  definitionEditorKey,
  DEPLOYMENT_EDITOR,
  editorOfActor,
  UNKNOWN_EDITOR,
} from './definition-editor';

import {
  type AgentContributions,
  NO_AGENT_CONTRIBUTIONS,
  refusedGuardrailConfigurations,
  unresolvedContributions,
} from './agent-contributions';
import {
  AgentFileConflictError,
  AgentFileError,
  type AgentFileIssue,
  agentGuardrailSelectionsSchema,
} from './agent-file';
import { resolveModelDescriptor } from './agent-file-catalog';
import type { AgentExpectedState, AgentFileSaveOptions } from './agent-file-writer';
import {
  type AgentOverrides,
  type AgentOverrideState,
  type AgentOverrideStore,
  type AgentOverrideVersionRecord,
  type AgentOverrideWriteResult,
  agentOverridesSchema,
  hashAgentOverrides,
} from './agent-override-store';
import {
  type ApprovalComparison,
  agentToolLevels,
  assertApprovalChange,
  lostEntries,
  type ToolDefaults,
  toolStandings,
  unversionedTool,
} from './approval-loosening';
import { rebuildsToolbox } from './code-agent-effective';
import { modelPolicyDenialOf, type BureauModelPolicyOptions } from './model-policy';
import { ownerOrLocal } from './owner-of-record';
import type { ToolApprovalMode } from './tool-approval';

/** The overrides of the code agents, as `bureau.agents.overrides` offers them. */
export interface CodeAgentOverrides {
  /**
   * Whether `id` is a code agent the catalog runs: a built-in agent, or the agent of a running
   * plugin (`plugin:name`). Not a file, a plugin's content agent, or a disabled plugin's agent.
   */
  isCodeAgent(id: string): boolean;
  /**
   * The overrides of code agent `id` in force now, with the hash a save names as its
   * `expectedHash`; `undefined` when `id` is not a code agent the catalog runs.
   */
  get(id: string): Promise<AgentOverrideState | undefined>;
  /**
   * The overrides saved for `id`, whether or not the catalog runs it: the agent of a disabled
   * plugin has its overrides when the plugin is enabled again. Empty when none were saved.
   */
  saved(id: string): Promise<AgentOverrides>;
  /**
   * Saves `overrides` as the next version of code agent `id`, replacing every override in
   * force (a key left out is no longer overridden), if those still hash to `options.expectedHash`.
   * Overrides equal to those in force write nothing. Fails with `AgentFileError`
   * `agent-file-not-found` for an identifier that is no agent, `agent-file-read-only` for an agent
   * file or a plugin's content agent, `agent-unavailable` for the agent of a plugin that is not
   * running, `agent-not-overridable` for a code agent that resolves no run options (so there is
   * nothing to apply an override to), `invalid-frontmatter` for overrides that are not well formed,
   * `unknown-tool` for a tool the deployment does not hold, `unknown-approval-tool` for an Asks
   * entry on a tool the agent may not use, `unknown-model` and `model-policy-denied` for a model
   * the catalog lacks or the policy forbids, `invalid-frontmatter` for a guardrail listed twice and
   * `invalid-guardrail-configuration` for a configuration its schema refuses (COR-2118),
   * `invalid-frontmatter` for an interceptor listed twice and `reference-unresolved` for one no
   * plugin contributes (COR-2253), and with
   * `AgentFileConflictError` when the overrides changed since, or were saved again as another
   * version than `options.expectedRevision` names (COR-3748); each writes nothing.
   */
  save(
    id: string,
    overrides: AgentOverrides,
    options: AgentExpectedState & AgentFileSaveOptions,
  ): Promise<AgentOverrideWriteResult>;
  /**
   * COR-3421 — who last edited code agent `id`, or its override version `version`; `undefined`
   * when `id` is not a code agent the catalog runs.
   */
  editorOf(id: string, version?: number, hash?: string): Promise<DefinitionEditor | undefined>;
  /**
   * COR-3422 — who saved each version of code agent `id` whose overrides hash `hash`, which is what
   * a run pins: a revert repeats a hash, and the exact version cannot be told. `undefined` for any
   * other agent.
   */
  editorsOfHash(id: string, hash: string): Promise<readonly DefinitionEditor[] | undefined>;
  /** The saved versions of code agent `id`, newest first; empty for any other identifier. */
  versions(id: string): Promise<readonly AgentOverrideVersionRecord[]>;
  /**
   * The overrides of code agent `id` in force, as this Bureau last read them from the store
   * ({@link load}) or saved them; empty for an agent never changed and for any other identifier.
   * Synchronous, so the catalog can hand a run the agent with its overrides applied.
   */
  inForce(id: string): AgentOverrides;
  /**
   * The tools code agent `id` states itself, before any override: what a version that does
   * not override `tools` allows. Empty for any other identifier.
   */
  ownTools(id: string): readonly string[];
  /**
   * Reads the overrides in force of every code agent from the store, for {@link inForce}. The
   * Bureau calls it once it is built and whenever the catalog is refreshed, so a version another
   * process saved on the same store is read then.
   */
  load(): Promise<void>;
  /**
   * COR-2230 — reads the overrides in force of code agent `id` from the store now, for {@link
   * inForce}; a no-op for any other identifier. A run another process started on a shared store
   * pinned the overrides it saw, so a Bureau that is about to compare that pin, or to continue
   * that run's claim, reads the store first rather than compare with what it loaded at boot.
   */
  reload(id: string): Promise<void>;
  /**
   * Saves version `version` of code agent `id` again as a new version, under the checks and
   * failures of {@link save}, and `agent-version-not-found` when no such version is stored.
   */
  restore(
    id: string,
    version: number,
    options: { readonly expectedHash: string } & AgentFileSaveOptions,
  ): Promise<AgentOverrideWriteResult>;
}

/** A code agent as its overrides are checked against it. */
interface OverridableAgent {
  /** The tools it states itself. */
  readonly tools: readonly string[];
  /** Whether it has a definition resolver, which an override is applied through. */
  readonly resolvesRuns: boolean;
  /** The levels its own tools are enforced at by default; one left out cannot be read. */
  readonly defaults?: ReadonlyMap<string, ToolApprovalMode> | undefined;
  /** Whether its own toolbox holds approval rules, which cannot be read as levels. */
  readonly ownRules?: boolean | undefined;
}

/**
 * `after` as a caller who may not loosen approvals saves it over the overrides `before` of code agent
 * `id`, or an `ApprovalLooseningError`. While neither set rebuilds the toolbox, the agent asks as it
 * does on its own, unchanged. A set that does is read as levels; going from one to the agent's own
 * toolbox, or away from one that holds rules, cannot be compared.
 *
 * A tool that `after` does not offer keeps the level `before` states for it, so it has that level
 * when it is offered again.
 */
function stricterOverrides(
  id: string,
  agent: OverridableAgent,
  before: AgentOverrides,
  after: AgentOverrides,
  defaults: ToolDefaults,
): AgentOverrides {
  const [rebuilt, rebuilds] = [rebuildsToolbox(before), rebuildsToolbox(after)];
  if (!rebuilt && !rebuilds) return after;
  const own = new Set(agent.tools);
  // A plugin's agent names its plugin's tool `send`, which the deployment holds as `plugin:send`.
  const plugin = id.slice(0, id.indexOf(':') + 1);
  const deployedName = (tool: string) => (own.has(tool) ? `${plugin}${tool}` : tool);
  const identityOf = (tool: string) => unversionedTool(deployedName(tool));
  const comparison: ApprovalComparison = {
    ...agentToolLevels({
      tools: agent.tools,
      declared: agent.defaults ?? new Map(),
      deployment: defaults,
      deployedName,
    }),
    identityOf,
  };
  const sideOf = (overrides: AgentOverrides, unread: boolean) => ({
    tools: toolStandings(overrides.tools ?? agent.tools, overrides.approvals),
    unread: unread ? 'own-toolbox' : undefined,
  });
  const held = sideOf(before, !rebuilt && agent.ownRules === true);
  let next = after;
  if (rebuilds) {
    const offered = new Set((after.tools ?? agent.tools).map(identityOf));
    const kept = Object.entries(lostEntries(held, sideOf(after, false), comparison)).filter(
      ([tool]) => !offered.has(identityOf(tool)),
    );
    if (kept.length > 0) {
      next = { ...after, approvals: { ...after.approvals, ...Object.fromEntries(kept) } };
    }
  }
  assertApprovalChange('stricter', held, sideOf(next, !rebuilds), comparison);
  return next;
}

/** What {@link createCodeAgentOverrides} reads from the catalog. */
export interface CodeAgentOverridesOptions {
  /** Where the versions live. */
  readonly store: AgentOverrideStore;
  /**
   * The code agents the catalog runs, by identifier: the built-in agents and the agents of running
   * plugins. `tools` is what each names itself, and `resolvesRuns` whether it has a definition
   * resolver, without which an override has nothing to be applied to.
   */
  readonly codeAgents: ReadonlyMap<string, OverridableAgent>;
  /**
   * Reads the levels the deployment's tools are enforced at when nothing states one. Omitted, no
   * level can be read.
   */
  readonly defaultApprovals?: (() => Promise<ToolDefaults>) | undefined;
  /** Whether `id` is the agent of a plugin that is not running, which the catalog lists `unavailable`. */
  readonly isUnavailable: (id: string) => boolean;
  /** Whether `id` names an agent the catalog lists as something other than a code agent. */
  readonly listsOtherAgent: (id: string) => boolean;
  /** The tool names the deployment's tool catalog holds. */
  readonly toolNames: () => ReadonlySet<string>;
  /** The deployment's model catalog as it is now. */
  readonly descriptors: () => readonly BackendDescriptor[];
  /** The model policy as it is now. */
  readonly modelPolicy: () => BureauModelPolicyOptions | undefined;
  /**
   * The guardrails a `guardrails` override may name, whose schemas check its configurations
   * (COR-2118). Omitted, no configuration is checked, as no guardrail resolves.
   */
  readonly contributions?: AgentContributions | undefined;
  /** Where the last editor of each version is kept (COR-3421). Omit for one kept in memory. */
  readonly definitionEditors?: DefinitionEditorStore | undefined;
}

function refused(
  code:
    | 'unknown-tool'
    | 'unknown-approval-tool'
    | 'unknown-model'
    | 'model-policy-denied'
    | 'invalid-frontmatter'
    | 'invalid-guardrail-configuration'
    | 'reference-unresolved',
  message: string,
  issues: readonly AgentFileIssue[],
): AgentFileError {
  return new AgentFileError(code, message, { code, message, issues });
}

function checkTools(
  overrides: AgentOverrides,
  agentTools: readonly string[],
  held: ReadonlySet<string>,
  kept: AgentOverrides['approvals'],
) {
  const own = new Set(agentTools);
  const missing = (overrides.tools ?? []).flatMap((name, index) =>
    own.has(name) || held.has(name)
      ? []
      : [{ path: `tools.${index}`, message: `No tool is named "${name}".`, reference: name }],
  );
  if (missing.length > 0) {
    throw refused(
      'unknown-tool',
      'The overrides name a tool the deployment does not hold.',
      missing,
    );
  }
  const allowed = new Set(overrides.tools ?? agentTools);
  // An entry the overrides in force keep for a tool they do not offer is one a save may repeat.
  const keptLevels = new Map(Object.entries(kept ?? {}));
  const strays = Object.entries(overrides.approvals ?? {}).flatMap(([name, level]) =>
    allowed.has(name) || keptLevels.get(name) === level
      ? []
      : [
          {
            path: `approvals.${name}`,
            message: `The agent may not use "${name}".`,
            reference: name,
          },
        ],
  );
  if (strays.length > 0) {
    throw refused(
      'unknown-approval-tool',
      'The overrides say how a tool asks that the agent may not use.',
      strays,
    );
  }
}

export function checkModels(
  overrides: AgentOverrides,
  descriptors: readonly BackendDescriptor[],
  policy: BureauModelPolicyOptions | undefined,
) {
  const named = [
    ...(overrides.model === undefined ? [] : [{ path: 'model', model: overrides.model }]),
    ...(overrides.models ?? []).map((model, index) => ({ path: `models.${index}`, model })),
  ];
  const unknown: AgentFileIssue[] = [];
  const denied: AgentFileIssue[] = [];
  for (const { path, model } of named) {
    const row = resolveModelDescriptor(model, descriptors);
    if ('code' in row) {
      unknown.push({ path, message: row.message, reference: model });
    } else if (modelPolicyDenialOf(row, policy) !== undefined) {
      denied.push({ path, message: `The model policy forbids "${model}".`, reference: model });
    }
  }
  if (unknown.length > 0) {
    throw refused(
      'unknown-model',
      'The overrides name a model the catalog does not hold.',
      unknown,
    );
  }
  if (denied.length > 0) {
    throw refused('model-policy-denied', 'The overrides name a model the policy forbids.', denied);
  }
}

/**
 * Refuses a `guardrails` override that lists an id twice, or configures a guardrail in a way its
 * schema refuses (COR-2118). A record stored before COR-2118 may repeat an id and still reads; a
 * save, or a restore of it, is checked as a new save is.
 */
function checkGuardrails(overrides: AgentOverrides, contributions: AgentContributions | undefined) {
  const unique = agentGuardrailSelectionsSchema.safeParse(overrides.guardrails ?? []);
  if (!unique.success) {
    throw refused(
      'invalid-frontmatter',
      'The overrides list a guardrail more than once.',
      unique.error.issues.map((issue) => ({
        path: ['guardrails', ...issue.path.map(String)].join('.'),
        message: issue.message,
      })),
    );
  }
  if (contributions === undefined) return;
  const issues = refusedGuardrailConfigurations(overrides, contributions);
  if (issues.length > 0) {
    throw refused(
      'invalid-guardrail-configuration',
      'The overrides configure a guardrail in a way it refuses.',
      issues,
    );
  }
}

/**
 * Refuses an `escalations` override that lists an id twice, or one no plugin contributes
 * (COR-2386), as an agent file's `escalations` is refused (COR-2109).
 */
function checkEscalations(
  overrides: AgentOverrides,
  contributions: AgentContributions | undefined,
) {
  const listed = overrides.escalations ?? [];
  const seen = new Set<string>();
  const repeated: AgentFileIssue[] = [];
  listed.forEach((id, index) => {
    if (seen.has(id)) {
      repeated.push({
        path: `escalations.${index}`,
        message: `"${id}" is listed more than once; list each escalation once`,
      });
    }
    seen.add(id);
  });
  if (repeated.length > 0) {
    throw refused(
      'invalid-frontmatter',
      'The overrides list an escalation more than once.',
      repeated,
    );
  }
  const unresolved = unresolvedContributions(
    { escalations: listed },
    contributions ?? NO_AGENT_CONTRIBUTIONS,
  );
  if (unresolved.length > 0) {
    throw refused(
      'reference-unresolved',
      `The overrides list ${unresolved.map((issue) => issue.message).join('; ')}. An escalation is listed as plugin:name; check that the plugin is loaded, or remove the entry.`,
      unresolved,
    );
  }
}

/**
 * Refuses an `interceptors` override that lists an id twice, or one no plugin contributes
 * (COR-2253), as an agent file's `interceptors` is refused: a run must not go on without a set the
 * save chose, and an id that resolves to nothing is a typo or a plugin that is gone. A restore of a
 * version naming a plugin since removed is refused the same way.
 */
function checkInterceptors(
  overrides: AgentOverrides,
  contributions: AgentContributions | undefined,
) {
  const listed = overrides.interceptors ?? [];
  const seen = new Set<string>();
  const repeated: AgentFileIssue[] = [];
  listed.forEach((id, index) => {
    if (seen.has(id)) {
      repeated.push({
        path: `interceptors.${index}`,
        message: `"${id}" is listed more than once; list each interceptor once`,
      });
    }
    seen.add(id);
  });
  if (repeated.length > 0) {
    throw refused(
      'invalid-frontmatter',
      'The overrides list an interceptor more than once.',
      repeated,
    );
  }
  const unresolved = unresolvedContributions(
    { interceptors: listed },
    contributions ?? NO_AGENT_CONTRIBUTIONS,
  );
  if (unresolved.length > 0) {
    throw refused(
      'reference-unresolved',
      `The overrides list ${unresolved.map((issue) => issue.message).join('; ')}. An interceptor is listed as plugin:name; check that the plugin is loaded, or remove the entry.`,
      unresolved,
    );
  }
}

/** The `overrides` member of the agent catalog; see {@link CodeAgentOverrides}. */
export function createCodeAgentOverrides(options: CodeAgentOverridesOptions): CodeAgentOverrides {
  const { store, codeAgents } = options;
  const isCodeAgent = (id: string) => codeAgents.has(id);
  const inForce = new Map<string, AgentOverrides>();

  async function loadOne(id: string): Promise<void> {
    const state = await store.current(id);
    const held = inForce.get(id);
    // The object held is kept while the store's overrides hash the same: the catalog caches the
    // agent it built from an overrides object by identity, and a read that changed nothing must
    // not rebuild it.
    if (held === undefined || hashAgentOverrides(held) !== state.hash) {
      inForce.set(id, state.overrides);
    }
  }

  /** Runs a write, then holds what is in force after it: the saved overrides, or the store's. */
  async function writing(
    id: string,
    write: () => Promise<{
      readonly result: AgentOverrideWriteResult;
      readonly overrides: AgentOverrides;
    }>,
  ): Promise<AgentOverrideWriteResult> {
    try {
      const { result, overrides } = await write();
      inForce.set(id, overrides);
      return result;
    } catch (error) {
      // A stale write lost to a save another process made: read what that save put in force.
      if (isCodeAgent(id)) await loadOne(id);
      throw error;
    }
  }

  function requireOverridable(id: string): OverridableAgent {
    const agent = codeAgents.get(id);
    if (agent !== undefined) {
      if (agent.resolvesRuns) return agent;
      throw new AgentFileError(
        'agent-not-overridable',
        `Agent "${id}" does not resolve its run options, so there is nothing an override could change.`,
      );
    }
    if (options.isUnavailable(id)) {
      throw new AgentFileError(
        'agent-unavailable',
        `Agent "${id}" belongs to a plugin that is not running, so it takes no overrides.`,
      );
    }
    if (options.listsOtherAgent(id)) {
      throw new AgentFileError(
        'agent-file-read-only',
        `Agent "${id}" is not a code agent, so it takes no overrides.`,
      );
    }
    throw new AgentFileError('agent-file-not-found', `No agent is named "${id}".`);
  }

  /** `overrides` parsed, before any await: the caller owns them. */
  function parse(overrides: AgentOverrides): AgentOverrides {
    const parsed = agentOverridesSchema.safeParse(overrides);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new AgentFileError('invalid-frontmatter', 'The overrides are not well formed.', {
        code: 'invalid-frontmatter',
        message: 'The overrides are not well formed.',
        issues,
      });
    }
    return parsed.data;
  }

  /** Refuses overrides the deployment cannot apply; `kept` are entries they may repeat. */
  function check(
    agent: OverridableAgent,
    overrides: AgentOverrides,
    kept: AgentOverrides['approvals'],
  ): void {
    checkTools(overrides, agent.tools, options.toolNames(), kept);
    checkModels(overrides, options.descriptors(), options.modelPolicy());
    checkGuardrails(overrides, options.contributions);
    checkInterceptors(overrides, options.contributions);
    checkEscalations(overrides, options.contributions);
  }

  const saveOptionsOf = (writeOptions: AgentExpectedState & AgentFileSaveOptions) => ({
    expectedHash: writeOptions.expectedHash,
    expectedVersion: writeOptions.expectedRevision,
    savedBy: ownerOrLocal(writeOptions.savedBy),
    owner: ownerOrLocal(undefined),
  });

  /**
   * What a save of `next` writes: `next`, or for a caller who may not loosen approvals what
   * {@link stricterOverrides} answers. The overrides compared are the ones `expectedHash` names,
   * which are the only ones the store then lets the save replace.
   */
  async function overridesToSave(
    id: string,
    next: AgentOverrides,
    current: AgentOverrideState,
    writeOptions: Pick<AgentFileSaveOptions, 'approvalChanges'> & { readonly expectedHash: string },
  ): Promise<AgentOverrides> {
    if (writeOptions.approvalChanges !== 'stricter') return next;
    const agent = requireOverridable(id);
    if (current.hash !== writeOptions.expectedHash) {
      throw new AgentFileConflictError(
        'agent-file-changed',
        `The overrides of agent "${id}" changed since they were read.`,
        current.hash,
      );
    }
    const defaults = (await options.defaultApprovals?.()) ?? { defaultOf: () => undefined };
    return stricterOverrides(id, agent, current.overrides, next, defaults);
  }

  const editors =
    options.definitionEditors ??
    createDefinitionEditorStore(textValueStore(new MemoryStorage()), () => {});
  const editorKeyOf = (id: string, version: number): string =>
    definitionEditorKey('override', id, version);

  /** COR-3421 — a save that made a version names its saver; one that changed nothing, nobody new. */
  async function savingWithEditor(
    id: string,
    { expectedHash, savedBy }: { readonly expectedHash: string } & AgentFileSaveOptions,
    save: () => Promise<AgentOverrideWriteResult>,
  ): Promise<AgentOverrideWriteResult> {
    const result = await save();
    if (result.version !== null && result.hash !== expectedHash) {
      const key = editorKeyOf(id, result.version);
      await editors.record(key, result.hash, editorOfActor(savedBy));
    }
    return result;
  }

  return {
    isCodeAgent,
    async get(id) {
      return isCodeAgent(id) ? store.current(id) : undefined;
    },
    async saved(id) {
      const { overrides } = await store.current(id);
      return overrides;
    },
    async editorOf(id, version, hash) {
      if (!isCodeAgent(id)) return undefined;
      if (version !== undefined) {
        return (await editors.read(editorKeyOf(id, version), hash)) ?? UNKNOWN_EDITOR;
      }
      const state = await store.current(id);
      // An agent nobody has changed is the host's code and its plugins'.
      if (state.version === null) return DEPLOYMENT_EDITOR;
      return (await editors.read(editorKeyOf(id, state.version), state.hash)) ?? UNKNOWN_EDITOR;
    },
    async editorsOfHash(id, hash) {
      if (!isCodeAgent(id)) return undefined;
      // The oldest versions are the ones removed, so the version a run was resolved from, the
      // newest then, is among these.
      const listed = await store.list(id);
      const matching = listed.filter((record) => record.hash === hash);
      if (matching.length === 0) {
        // The host's own code and its plugins', when the overrides are none and no save made them:
        // which only a history with nothing removed can say.
        const unsaved = hash === hashAgentOverrides({}) && (await store.history(id)) !== undefined;
        return [unsaved ? DEPLOYMENT_EDITOR : UNKNOWN_EDITOR];
      }
      return Promise.all(
        matching.map(
          async (record) =>
            (await editors.read(editorKeyOf(id, record.version), hash)) ?? UNKNOWN_EDITOR,
        ),
      );
    },
    async save(id, overrides, writeOptions) {
      // Read before the first await: the caller owns `writeOptions`.
      const saveOptions = saveOptionsOf(writeOptions);
      const { savedBy, approvalChanges } = writeOptions;
      const writer = { expectedHash: saveOptions.expectedHash, savedBy, approvalChanges };
      const agent = requireOverridable(id);
      const parsed = parse(overrides);
      return writing(id, async () => {
        const current = await store.current(id);
        check(agent, parsed, current.overrides.approvals);
        const next = await overridesToSave(id, parsed, current, writer);
        return {
          result: await savingWithEditor(id, writer, () => store.save(id, next, saveOptions)),
          overrides: next,
        };
      });
    },
    async versions(id) {
      return isCodeAgent(id) ? store.list(id) : [];
    },
    async restore(id, version, writeOptions) {
      const saveOptions = saveOptionsOf(writeOptions);
      const { savedBy, approvalChanges } = writeOptions;
      const writer = { expectedHash: saveOptions.expectedHash, savedBy, approvalChanges };
      const agent = requireOverridable(id);
      const versions = await store.list(id);
      const restored = versions.find((record) => record.version === version)?.overrides;
      // Checked again: a tool or model a version named may have gone from the deployment since.
      if (restored !== undefined) check(agent, restored, restored.approvals);
      return writing(id, async () => {
        const next =
          restored && (await overridesToSave(id, restored, await store.current(id), writer));
        return {
          result: await savingWithEditor(id, writer, () =>
            // What is saved is the version, or the version with the levels it keeps.
            next === undefined || next === restored
              ? store.restore(id, version, saveOptions)
              : store.save(id, next, saveOptions),
          ),
          overrides: next ?? {},
        };
      });
    },
    inForce(id) {
      return (isCodeAgent(id) ? inForce.get(id) : undefined) ?? {};
    },
    ownTools(id) {
      return (isCodeAgent(id) ? codeAgents.get(id)?.tools : undefined) ?? [];
    },
    async load() {
      await Promise.all([...codeAgents.keys()].map(loadOne));
    },
    async reload(id) {
      if (isCodeAgent(id)) await loadOne(id);
    },
  };
}
