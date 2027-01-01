/**
 * The file-based half of Bureau's agent catalog (COR-1524): the agents in a directory of
 * Markdown files, loaded, validated, kept current, and written back.
 *
 * ## Loading
 *
 * Every `*.md` file in the directory is an agent whose identifier is the filename without the
 * extension. Dotfiles, other extensions, and directories are ignored. A file that cannot be used
 * is still listed, with `state: 'invalid'` and a typed {@link AgentFileProblem}; it never runs and
 * it never affects another agent. A file's model must be in the deployment's model catalog and its
 * tools in the tool catalog it was given, and its identifier must not be a code-defined agent's.
 *
 * ## Watching
 *
 * The agent source (COR-1702) loads the files and reports changes outside Bureau; the directory
 * source watches, rescans, and backs the watch up with a poll. `definition-scanner.ts`, shared
 * with the workflow files (COR-1527), evaluates what the source loads.
 *
 * ## Revisions
 *
 * A ready file agent carries a `definitionRevision` that rises every time its file's content
 * changes (COR-1584), kept per identifier by `agent-revision-store.ts`. Each scan settles it after
 * the files are evaluated and before the scan's entries replace the previous ones, so by the time
 * `refresh()` resolves or `onChange` fires, the listing, the agent object's generation profile, and
 * the record all agree. Every scan reads the record of every ready file, so a catalog that missed
 * another process's edits agrees with the record on its next scan, and a revision that changed
 * with the content unchanged is a change `onChange` reports. A record that cannot be read or
 * written leaves the agent listed at its last known revision (1 if none is known) with a
 * diagnostic naming it, reported when the failure is new rather than on every scan, and the next
 * scan tries again.
 * The model catalog is not part of a file's content: a revalidation against a new model catalog
 * keeps the revision.
 *
 * ## References and compaction (COR-1866)
 *
 * A file's `references` name documents beside it (`agent-reference-documents.ts`). Every scan reads
 * them again, even for a file whose bytes did not change, because a document changes the agent
 * without changing the file. The revision identity is then not the file's hash but the identity
 * hash that folds in each document's digest (the file's own hash when there are no references), so
 * editing a document raises the `definitionRevision`; `definitionHash` and `expectedHash` stay the
 * file's bytes. While any agent has references the catalog also re-reads them at the source's own
 * poll interval (`AgentSource.referencePollMilliseconds`; none under a source that does not
 * watch) and rescans when one moved, because a source reports changes to agent files and not to
 * the documents they name. The source stamps each document (an ETag, or a file's size, inode and
 * modification time), and a document whose stamp is unchanged is not read again.
 *
 * A file with `compaction` enabled is `invalid` (`invalid-frontmatter`, path `compaction`) while
 * the deployment has no summarizer (`models.summarizer()`). Nothing tells the catalog the
 * `context.summarizerModel` setting changed, so the Bureau calls {@link AgentFileCatalog.revalidate}
 * when it does; a model catalog replace revalidates on its own.
 *
 * @module agent-file-catalog
 */

import type { RuntimeServices, TypedEventTarget } from '@lostgradient/lifecycle';
import {
  type AgentSkillDescriptor,
  type AgentSkills,
  type BackendDescriptor,
  type ContextManagementOptions,
  createAgent,
  createExternalAgent,
  type ExternalRunner,
  type GenerateFunction,
  type GuardrailAdditions,
  NonRecoverablePolicyError,
  shouldRetryProviderError,
  stopWhen,
} from '@lostgradient/operative';
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import {
  type ApprovalStatus,
  type CapabilityTier,
  readToolShortDescription,
  readToolTitle,
  resolveCapabilityTier,
  type Tool,
  type ToolSecretResolver,
} from 'armorer';

import type { AnyRunnableAgent, DroppedCodeAgentBehavior } from './agent-catalog';
import {
  agentIdRenameRetirementIntent,
  type AgentIdRenameRecord,
  type AgentIdRenameStore,
} from './agent-id-rename-store';
import type { HiddenModel } from './agent-models';
import { assertWorkingFolderForKey, type OverlapsOwnFolder } from './agent-working-folder';
import { createAgentSkills } from './agent-skills';
import {
  type AgentWorkerChoice,
  isWorkerModel,
  sameWorkerChoice,
  unsupportedWorkerSettings,
  WORKER_STANDING_MESSAGES,
  type WorkerFileAgents,
  type WorkerStanding,
  workerChoiceOf,
  isUnsavedProblem,
  workerDescriptorOf,
  workerHelpersProblem,
  workerRowOf,
  workerShapeIssues,
  workerStandingProblem,
} from './agent-file-worker';
import {
  AGENT_COMPACTION_DEFAULT_THRESHOLD_PERCENT,
  AGENT_FILE_SIZE_LIMIT,
  type AgentCostLimit,
  type AgentFileDefinition,
  type AgentFileDefinitionInput,
  type AgentFileIssue,
  type AgentFileProblem,
  AgentFileError,
  AgentSnapshotError,
  agentFileInputOf,
  type CodexAgentBilling,
  checkAgentIdentifier,
  decodeAgentFile,
  hashAgentFileBytes,
  parseAgentFile,
  serializeNewAgentFile,
} from './agent-file';
import {
  type AgentReferenceDigest,
  type AgentReferenceDocument,
  digestsOf,
  loadReferenceDocuments,
  type ReferenceCache,
  referenceCacheKey,
  referenceIdentity,
  renderInstructions,
  sameDigests,
} from './agent-reference-documents';
import { bindCompactionToRuns, createFileAgentCompactor } from './file-agent-compaction';
import { isNamespacedIdentifier } from './namespaced-identifier';
import {
  createFileAgentGenerate,
  createFixedFileAgentGenerate,
  ModelPolicyDeniedError,
} from './file-agent-generate';
import {
  costBudgetOptions,
  costEstimationOptions,
  toolboxBudgetOf,
  usdPricingOfRow,
} from './file-agent-cost-budget';
import {
  type AgentContributions,
  guardrailAdditionsOf,
  NO_AGENT_CONTRIBUTIONS,
  interceptorsOf,
  refusedGuardrailConfigurations,
  unresolvedContributions,
} from './agent-contributions';
import {
  guardrailIdentity,
  type OwnerGuardrailCopy,
  ownerCopiesNamedBy,
  withOwnerGuardrails,
} from './owner-guardrails';
import {
  createToolApprovalHooks,
  defaultToolApproval,
  enforcedDefaultApproval,
  type ToolApprovalMode,
} from './tool-approval';
import {
  approvalsOfDefinition,
  assertApprovalChange,
  defaultLevels,
  type SavedToolLevels,
} from './approval-loosening';
import { type AgentRevisionRecord, createAgentRevisionStore } from './agent-revision-store';
import {
  createDefinitionEditorStore,
  definitionDigest,
  type DefinitionEditor,
  type DefinitionEditorStore,
  definitionEditorKey,
  DEPLOYMENT_EDITOR,
  editorOfActor,
  type StoredDefinitionEditor,
  UNKNOWN_EDITOR,
} from './definition-editor';
import {
  type AgentFileSaveOptions,
  type AgentFileWriter,
  type AgentFileWriteResult,
  type KeptCodexPayer,
  type WorkerChoiceWrite,
  createAgentFileWriter,
  warningOf,
} from './agent-file-writer';
import {
  type AgentVersionInput,
  type AgentVersionRecord,
  changedDefinitionKeys,
  createAgentVersionStore,
} from './agent-version-store';
import type { AgentSnapshot } from './agent-snapshot-store';
import type { SkillArtifactLoader, SkillCatalogRevision, SkillEventMap } from './skills';
import { type BureauModelPolicyOptions, modelPolicyDenialOf } from './model-policy';
import { isOfferedCatalogRow, type Models } from './models/create-models';
import { ModelSetupError } from './models/model-setup-error';
import { ownerOrLocal } from './owner-of-record';
import { createDefinitionScanner, type DefinitionScannerHealth } from './definition-scanner';
import type { AgentSource, DefinitionEntry } from './sources/definition-source';

/**
 * What a code-defined agent states about itself, read-only (COR-1818), so an editor can show it and
 * offer to duplicate it into an agent file. It is read from the agent object, never from a file:
 * an agent that is not a `createAgent` result states less, and each statement it does not make is
 * `null` or empty here. COR-2009: for a built-in agent it is read with the saved overrides in force
 * applied, as its runs get it, so its `model`, `models`, `tools` and `instructions` are the effective
 * ones.
 */
export interface AgentCodeDefinition {
  /** The agent's display name. */
  readonly name: string;
  /** The agent's description, or `null` when it declares none. */
  readonly description: string | null;
  /**
   * The model the agent's next step would use with no override, written `<provider>/<model>`, or
   * `null` when the agent's generate attaches no single model (a scripted or routed agent).
   */
  readonly model: string | null;
  /** The models a session of the agent may be switched to, written `<provider>/<model>`. */
  readonly models: readonly string[];
  /** The names the model calls the agent's tools by (`StandaloneAgent.toolNames`). */
  readonly tools: readonly string[];
  /**
   * The executable skills the agent can activate, by name: the skills available in the catalog
   * revision it was composed with (`createAgentSkills`). Not `skillDescriptors`, which only
   * describe the agent.
   */
  readonly skills: readonly string[];
  /** The descriptive Agent Card skills the agent declares. */
  readonly skillDescriptors: readonly AgentSkillDescriptor[];
  /** The system instructions the agent was created with, or `null` when it has none. */
  readonly instructions: string | null;
}

/** One agent as an editor needs it: the listing, the file's exact text, and what it parses to. */
export interface AgentFileDetail extends AgentListing {
  /**
   * For a code-defined agent, what it states about itself; absent for a file agent, whose
   * {@link AgentFileDetail.definition} is the parsed file.
   */
  readonly codeDefinition?: AgentCodeDefinition | undefined;
  /**
   * COR-2232 — what a copy of this code agent would lose, which `duplicate` reports after the
   * write; absent for a file agent and a built-in agent, which lose nothing.
   */
  readonly dropped?: readonly DroppedCodeAgentBehavior[] | undefined;
  /**
   * COR-2234 — for a copy, the version of the agent it was made from as that agent is now (a code
   * agent's version, a file agent's `hash`), or `null` when that agent is not loaded. Absent when
   * the file records no source.
   */
  readonly fromNow?: string | null | undefined;
  /** The file's exact text, or `null` when its bytes could not be read as UTF-8. */
  readonly text: string | null;
  /** What the frontmatter and body parse to, or `null` when the file does not parse. */
  readonly definition: AgentFileDefinition | null;
  /**
   * COR-2020 — the size of each reference document the agent read, in the order its `references`
   * lists them, so an editor can show "Refund policy.md 4 KB". Absent for a code agent, a file with
   * no references, and a file whose documents could not all be read. A file that waits for setup
   * has them.
   */
  readonly referenceSizes?: readonly AgentReferenceSize[] | undefined;
  /**
   * COR-3670 — each of those documents as it was read, in the same order: what a save sends back as
   * `expectedReferences`. Absent where `referenceSizes` is.
   */
  readonly referenceDocuments?: readonly AgentReferenceState[] | undefined;
  /**
   * COR-3736 — what a person reads before they save a file whose text was changed outside the
   * operations since it was last saved. Absent when there is nothing to read, which it always is
   * where a Worker runs what anybody saved.
   */
  readonly textChange?: AgentTextChange | undefined;
}

/** COR-3736 — how a file's text differs from what a person last saved here. */
interface AgentTextChange {
  /**
   * What to read: beside {@link AgentLastSavedText.text} the definition as it is, written the same
   * way, and with nothing to compare the file's exact text.
   */
  readonly text: string;
  /** The newest version a person saved, or `null` when nobody has saved this agent here. */
  readonly lastSaved: AgentLastSavedText | null;
}

/** COR-3736 — the newest version of an agent that a person saved. */
interface AgentLastSavedText {
  /** The version's `revision`. */
  readonly revision: number;
  /** When it was saved, as an ISO timestamp. */
  readonly savedAt: string;
  /** Its definition as an agent file, or `null` when an operation doesn't write what changed. */
  readonly text: string | null;
}

/** COR-3670 — one reference document as a person reads it before they save its agent. */
interface AgentReferenceState extends AgentReferenceDocument {
  /**
   * Whoever reads it hasn't saved the agent with this document as it is now. Always `false` where a
   * Worker runs what anybody saved.
   */
  readonly changed: boolean;
}

/** COR-2020 — one reference document of a ready file agent, and how large it is. */
export interface AgentReferenceSize {
  /** The path the agent file's `references` names, relative to the agent file's directory. */
  readonly path: string;
  /** The byte length of the document's text, encoded as UTF-8: what a run of the agent reads. */
  readonly size: number;
}

/** `definition` as an agent file that holds nothing else, so two of them compare line by line. */
function textOfDefinition(definition: AgentFileDefinition): string {
  return new TextDecoder().decode(serializeNewAgentFile(agentFileInputOf(definition)));
}

const referenceSizeEncoder = new TextEncoder();

/** The size of each document `documents` holds, in their order. */
function referenceSizesOf(
  documents: readonly AgentReferenceDocument[],
): readonly AgentReferenceSize[] {
  return documents.map(({ path, content }) => ({
    path,
    size: referenceSizeEncoder.encode(content).byteLength,
  }));
}

/** One tool of the deployment's tool catalog, by the name an agent file uses. */
export interface AgentToolDescription {
  readonly name: string;
  /** The tool's model-facing description: a prompt, which can run to several paragraphs. */
  readonly description: string;
  /**
   * The one line a screen shows for the tool: its `metadata.shortDescription`, or `null` when it
   * declares none, in which case a screen derives a line from `description`.
   */
  readonly shortDescription: string | null;
  /**
   * The tool's name for a person ("Issue refund" for `issue-refund`): its `metadata.title`, or the
   * `title` an MCP server gave it, or `null` when it has neither, in which case a screen shows the
   * identifier (COR-2009).
   */
  readonly title: string | null;
  /**
   * The tool's input as a JSON Schema (draft 2020-12, the `input` side), or `null` when the schema
   * cannot be written as one. Another process never receives a function, so a screen that shows
   * what the tool takes reads this.
   */
  readonly inputSchema: Readonly<Record<string, unknown>> | null;
  /**
   * What the tool may technically do, from the tool's own `metadata` (`readOnly`, `mutates`,
   * `dangerous`) or its `readonly`/`mutating`/`dangerous` tags, or `null` when it declares none:
   * Armorer never reads an unclassified tool as read-only.
   */
  readonly tier: CapabilityTier | null;
  /**
   * What happens by default when an agent calls the tool: the rule a file agent's tool follows
   * when its `approvals` says nothing (COR-1913, `TOOL_APPROVAL_DEFAULT_MODE`, `on-changes`)
   * applied to {@link AgentToolDescription.tier}, so `allow` for a read-only tool and `ask` for a
   * tool that changes something, is dangerous, or declares nothing. A tool that carries its own
   * Default asks level in its metadata (`defaultApproval`: `never`, `on-changes` or `always`, which
   * the host sets from a tool source's saved setting, COR-2436) follows that level instead, and the
   * agent hooks enforce it the same way. A file's own `approvals` entry for the tool replaces it
   * for that agent: this is the default, not any one agent's setting.
   */
  readonly defaultApproval: Exclude<ApprovalStatus, 'deny'>;
  /**
   * The level the tool is enforced at when an agent's file states none, one value every reader
   * and the approval hook share (`enforcedDefaultApproval`): the pick its source stored (the host
   * gives every tool of a saved source one, Always for a dangerous tool), else Never for a tool
   * that only reads and On changes for the rest.
   */
  readonly defaultAsks: Exclude<ToolApprovalMode, 'blocked'>;
  /**
   * Where the tool comes from: `skill` for a tool a skill brings (its `metadata.skill` names the
   * skill, COR-2009), whoever registered it; otherwise `bureau` for a tool Bureau adds itself (the
   * settings and workflow tools, and the built-in `bureau` plugin's), `plugin` for a tool another
   * plugin contributes (`plugin:name`, COR-1892), `host` for a tool the host passed in
   * `agentSource.tools`.
   */
  readonly source: 'host' | 'bureau' | 'plugin' | 'skill';
  /**
   * The plugin that contributes the tool: set when it comes from a plugin other than the built-in
   * one, whether {@link AgentToolDescription.source} is `plugin` or `skill`, else `null`.
   */
  readonly plugin: string | null;
  /** The skill that brings the tool when {@link AgentToolDescription.source} is `skill`, else `null`. */
  readonly skill: string | null;
  /**
   * The identifiers of the agents that use the tool now, sorted: a ready agent file that lists it
   * in `tools`, and a code-defined agent that names it. Read from the definitions as they stand,
   * so it changes when a file does.
   */
  readonly users: readonly string[];
  /**
   * What an agent's own file states for the tool in its `approvals`, by agent identifier, for the
   * users whose file states one: a user with no entry follows {@link
   * AgentToolDescription.defaultApproval}. A code-defined agent never appears, because its
   * approvals are a function the catalog cannot read. Read from the definitions as they stand,
   * never stored.
   */
  readonly userApprovals: Readonly<Record<string, ToolApprovalMode>>;
}

/**
 * A tool's input schema, capability tier, and default approval. The schema is the one Armorer
 * serializes the tool with; a tool whose schema cannot be written as JSON Schema reports `null`
 * rather than failing the whole catalog.
 */
export function describeToolCapability(
  tool: Pick<Tool, 'metadata' | 'tags' | 'toJSON'>,
): Pick<AgentToolDescription, 'inputSchema' | 'tier' | 'defaultApproval' | 'defaultAsks'> {
  const tier = resolveCapabilityTier(tool.metadata, tool.tags);
  const asks = enforcedDefaultApproval(tool.metadata, tier);
  let inputSchema: Readonly<Record<string, unknown>> | null;
  try {
    inputSchema = { ...tool.toJSON().input };
  } catch {
    inputSchema = null;
  }
  return {
    inputSchema,
    tier: tier ?? null,
    // What the enforced level means for an ordinary call, and the level itself (COR-2436).
    defaultApproval: defaultToolApproval(tier, asks),
    defaultAsks: asks,
  };
}

/**
 * The skill a tool belongs to: its `metadata.skill`, the name of the skill that brings it, when that
 * is a non-blank string (COR-2009), else `undefined`.
 */
export function readToolSkill(metadata: Tool['metadata']): string | undefined {
  const value = metadata?.['skill'];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Where the tool `name` comes from, the plugin that contributes it, and the skill that brings it. */
function toolOrigin(
  name: string,
  tool: Pick<Tool, 'metadata'>,
  options: Pick<AgentFileCatalogOptions, 'bureauToolNames' | 'pluginToolNames'>,
): Pick<AgentToolDescription, 'source' | 'plugin' | 'skill'> {
  const plugin =
    options.pluginToolNames?.has(name) === true ? name.slice(0, name.indexOf(':')) : null;
  const skill = readToolSkill(tool.metadata);
  if (skill !== undefined) return { source: 'skill', plugin, skill };
  if (options.bureauToolNames?.has(name) === true) {
    return { source: 'bureau', plugin: null, skill: null };
  }
  if (plugin !== null) return { source: 'plugin', plugin, skill: null };
  return { source: 'host', plugin: null, skill: null };
}

/** The reserved name of the implicit Bureau-wide agent, which no longer exists. No file may take its name. */
export const RESERVED_DEFAULT_AGENT_IDENTIFIER = 'bureau';

/**
 * COR-2009 — why a listed agent cannot run now, though Bureau knows it: the plugin that ships it is
 * disabled. Enabling the plugin and restarting makes the agent available again.
 */
export interface AgentUnavailability {
  /** `plugin-disabled`: the plugin that ships the agent is disabled. */
  readonly code: 'plugin-disabled';
  /** The reason as a person reads it, naming the plugin by its title: `Plugin Demo is disabled`. */
  readonly message: string;
}

/** One agent in {@link BureauAgentCatalog.list}, code-defined or from a file. */
export interface AgentListing {
  /** A code agent's map key, or a file agent's filename without `.md`. */
  readonly id: string;
  readonly source: 'code' | 'file';
  /** Explicit runtime for a Codex-backed agent. */
  readonly runtime?: 'codex';
  /**
   * `ready` runs; `invalid` is a file that cannot be used (see `problem`); `unavailable` is a code
   * agent of a disabled plugin (COR-2009), listed read-only so it can be read and duplicated, never
   * run (see `unavailable`); `disabled` is an agent a person disabled (COR-2429), which can be read
   * and enabled again, and runs nothing until then.
   */
  readonly state: 'ready' | 'invalid' | 'unavailable' | 'disabled';
  /** The display label. For an invalid file, the identifier. */
  readonly name: string;
  readonly description: string | null;
  /**
   * Whether the agent opts into A2A: a file agent's `a2a` frontmatter. Always `false` for a code
   * agent, which opts in through the handler's A2A allowlist.
   */
  readonly a2a: boolean;
  /** The deployment's owner of record. A file has no owner field. */
  readonly owner: string;
  /** The SHA-256 of the file's bytes, for a file agent whose file could be read. */
  readonly definitionHash?: string;
  /**
   * The revision the agent's definition is at: the generation profile's revision for a
   * code-defined agent, and the persisted revision (`agent-revision-store.ts`) for a ready file
   * agent. Absent for an invalid file.
   */
  readonly definitionRevision?: number;
  /** Why an `invalid` file cannot run. */
  readonly problem?: AgentFileProblem;
  /**
   * COR-1873 — the plugin that ships the agent, for a file of a plugin's read-only layer
   * (`plugin:name`), or for a code agent of a disabled plugin (COR-2009). Such an agent cannot be
   * written; `duplicate` copies it into the owner's source. Absent for an owner's file and for any
   * other code agent.
   */
  readonly plugin?: string;
  /** COR-2009 — why an `unavailable` agent cannot run. Absent for every other state. */
  readonly unavailable?: AgentUnavailability;
  /** COR-2233 — the label a plugin gave its code agent (`PluginAgent.title`); absent without one. */
  readonly title?: string;
  /**
   * COR-2233 — `hidden` for a plugin's code agent that only workflows, children and direct starts
   * run (`PluginAgent.visibility`): `bureau.agents.list` still lists it, with this flag, and a
   * client that offers agents for a chat (Chat does) leaves it out. Absent for every other agent.
   */
  readonly visibility?: 'hidden';
}

/** The plugin a listed file belongs to: the namespace of a `plugin:name` the identifier check accepted. */
function pluginOfListing(id: string, problem: AgentFileProblem | undefined): string | undefined {
  if (problem?.code === 'invalid-identifier' || !isNamespacedIdentifier(id)) return undefined;
  return id.slice(0, id.indexOf(':'));
}

/** What changed in one rescan, by identifier. */
export interface AgentCatalogChange {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  /** Of `added` and `changed`, the identifiers whose file is invalid now and cannot run. */
  readonly rejected: readonly string[];
  /**
   * COR-3670 — the same change to a caller from whom `hides` withholds rows, or `undefined` for no
   * change. Set when an agent names a paired Worker, whose standing is only for who paired it.
   */
  readonly seenBy?: ((hides: HiddenModel) => AgentCatalogChange | undefined) | undefined;
}

/** COR-3670 — an agent that can't start because of its Worker, and why. */
interface WorkerAgentProblem {
  readonly agentName: string;
  readonly message: string;
}

/** The tie between a file agent object and the definition it was built from. */
export interface FileAgentBinding {
  readonly id: string;
  /**
   * The agent's identity hash: the SHA-256 of the file's bytes, or, for an agent with references,
   * the hash that also folds in the digest of each document it read. A snapshot is keyed by it.
   */
  readonly hash: string;
  readonly definition: AgentFileDefinition;
  /**
   * COR-2152 — the model the definition's `model` resolved to when the agent was built, as
   * `<provider>/<model>`: what a snapshot of the run pins.
   */
  readonly resolvedModel: string;
  /** The documents the definition's `references` named, as the agent was given them. */
  readonly referenceDocuments?: readonly AgentReferenceDocument[];
  /**
   * COR-2120 — the owner guardrails the definition named, as the agent was built with them: each
   * one's id, digest and parsed definition. What a snapshot of a run keeps, so a resumed run
   * rebuilds the guardrails it began with and not what the owner's files say now.
   */
  readonly guardrailDefinitions?: readonly OwnerGuardrailCopy[];
  /**
   * The definition revision the agent was built at, which a run keeps on its reference. Absent
   * for an agent rebuilt from a snapshot for a run that recorded none, so that rebuilding does not
   * record a revision 1 the run never had.
   */
  readonly definitionRevision?: number;
}

const fileAgentBindings = new WeakMap<object, FileAgentBinding>();

/** The definition `agent` was built from, when it is a file agent. */
export function readFileAgentBinding(agent: object): FileAgentBinding | undefined {
  return fileAgentBindings.get(agent);
}

const fileAgentCostBudgets = new WeakMap<
  object,
  { readonly budget: AgentCostLimit; readonly models: readonly string[] | undefined }
>();

/**
 * The `limits.cost` of the file agent `agent` was built from, and the `models` list that says which
 * rows a session of it may be switched to (COR-1921). Unlike {@link readFileAgentBinding} it also
 * answers for an `ephemeral` agent, whose budget is enforced all the same.
 */
export function readFileAgentCostBudget(
  agent: object,
): { readonly budget: AgentCostLimit; readonly models: readonly string[] | undefined } | undefined {
  return fileAgentCostBudgets.get(agent);
}

/**
 * Why `name` cannot be granted against `catalog`, or `undefined` when it can. A name can hold
 * several records, a shadowed one among them, and the skill a run would get is the available one.
 */
function skillGrantRefusal(
  name: string,
  catalog: SkillCatalogRevision | undefined,
): string | undefined {
  const records = catalog?.records.filter((record) => record.name === name) ?? [];
  if (records.some((record) => record.available)) return undefined;
  const refused = records.find((record) => record.unavailableReason !== 'shadowed') ?? records[0];
  return refused === undefined
    ? `"${name}", which is not in the deployment's skill catalog`
    : `"${name}", which is not available (${refused.unavailableReason ?? 'unknown reason'})`;
}

/** What the catalog needs to give a file agent the skills its `skills` names (COR-1975). */
export interface AgentFileSkills {
  /**
   * The deployment's skill catalog as it is now, or `undefined` while it has none. Read when a run
   * starts, which binds the run's offer; each time the run uses a skill, which narrows it; and when
   * a write grants a skill.
   */
  readonly catalog: () => SkillCatalogRevision | undefined;
  /** Reads a catalog record's bundle, for a skill a run activates. */
  readonly loadArtifact: SkillArtifactLoader;
  /** Where the skill lifecycle events of a file agent's runs are dispatched. */
  readonly events?: TypedEventTarget<SkillEventMap> | undefined;
}

/** What a host answers for an agent file that Codex can run now. */
interface ResolvedCodexFileAgent {
  readonly runner: ExternalRunner;
  readonly descriptor: BackendDescriptor;
  /** COR-3265 — who pays for its runs, which a new agent's file is written with. */
  readonly billing?: CodexAgentBilling | undefined;
}

/**
 * COR-3265 — a host's refusal of an agent whose `codex.billing` is not the payer Codex would use.
 * `unusedPayer` is for the writer, which saves a change that leaves the payer as it was, and is
 * never part of the problem a listing or a fault carries.
 */
interface CodexPayerRefusal extends AgentFileProblem {
  readonly unusedPayer: {
    /** The row the agent would run on, billed as its file says. */
    readonly descriptor: BackendDescriptor;
    /** Whether Codex lists the agent's model now. */
    readonly modelListed: boolean;
  };
}

function isCodexPayerRefusal(
  problem: AgentFileProblem | CodexPayerRefusal,
): problem is CodexPayerRefusal {
  return 'unusedPayer' in problem;
}

/** Resolves the Codex configuration of an agent file to what runs it, or to why nothing does. */
export type CodexFileAgentResolver = (
  definition: AgentFileDefinition,
) => ResolvedCodexFileAgent | CodexPayerRefusal | AgentFileProblem;

export interface AgentFileCatalogOptions {
  /** Where the agent files come from and are written back to. */
  readonly source: AgentSource;
  readonly codexFileAgent?: CodexFileAgentResolver | undefined;
  /** The host's own folders, as {@link BureauOptions.overlapsOwnFolder} says. */
  readonly overlapsOwnFolder?: OverlapsOwnFolder | undefined;
  /** The paired Workers, as {@link BureauOptions.workerFileAgents} says (COR-3670). */
  readonly workerFileAgents?: WorkerFileAgents | undefined;
  /** Identifiers a file may not take: the code-defined agents and the default agent. */
  readonly reservedIdentifiers: ReadonlySet<string>;
  /** The deployment's tool catalog, by the name an agent file uses. */
  readonly tools: Readonly<Record<string, Tool>>;
  /** The levels saved for those tools, as {@link BureauOptions.savedToolApprovals} says. */
  readonly savedToolApprovals?: (() => Promise<SavedToolLevels>) | undefined;
  /**
   * The names in {@link AgentFileCatalogOptions.tools} that Bureau added itself rather than the
   * host (`AgentToolDescription.source`). Omitted, every tool is the host's.
   */
  readonly bureauToolNames?: ReadonlySet<string> | undefined;
  /**
   * The names in {@link AgentFileCatalogOptions.tools} that a plugin other than the built-in
   * `bureau` plugin contributes (`plugin:name`, COR-1892). Omitted, none is.
   */
  readonly pluginToolNames?: ReadonlySet<string> | undefined;
  /**
   * COR-2236 — the tools (`plugin:name`) that disabled plugins contribute, which no tool catalog
   * holds until the plugin is enabled. A file may name one: a write is accepted, and the file is
   * `needs-setup` (an `invalid` listing whose problem is `needs-setup`) until the tool is in
   * {@link AgentFileCatalogOptions.tools}. A name in neither is `unknown-tool`.
   */
  readonly unavailableTools?: ReadonlySet<string> | undefined;
  /** The tools this kind of host never offers, as {@link BureauOptions.unsupportedTools} says (COR-3660). */
  readonly unsupportedTools?:
    Readonly<Record<string, { readonly reason: string; readonly remedy: string }>> | undefined;
  readonly models: Pick<Models, 'catalog' | 'summarizer'>;
  /** Turns a catalog model into the function a run calls. The host holds the credentials. */
  readonly resolveGenerate: (descriptor: BackendDescriptor) => GenerateFunction;
  readonly runtime: RuntimeServices;
  /**
   * The secret that signs the tool approvals a file agent raises (COR-1913), which must be the same
   * across restarts and across the processes that resolve them. Without one an approval is raised
   * unsigned and `reviews.resolve` refuses to approve it (`NOT_CONFIGURED`); it can only be denied.
   */
  readonly approvalSecret?: string | undefined;
  /**
   * The clock those approvals are signed on (COR-3319): the Bureau's `displayClock`, which it judges
   * their expiry by. Omitted, the toolbox's own default.
   */
  readonly approvalNow?: (() => number) | undefined;
  /**
   * The tools a person allowed for the rest of the chat a run belongs to (COR-1828), read when the
   * run's tool call is decided. Omitted, nothing is remembered. A run whose context names no run id
   * has no chat to read, so its calls ask as the agent file says.
   */
  readonly rememberedTools?: ((runId: string) => Promise<ReadonlySet<string>>) | undefined;
  /**
   * Reads a secret answer back for a tool that declares `acceptsSecrets` (COR-1920). A file
   * agent's per-run toolbox is built here, so it is handed the resolver the Bureau's own toolbox
   * has; without one such a tool sees no secret.
   */
  readonly secretResolver?: ToolSecretResolver | undefined;
  /**
   * The plugin guardrails and interceptors a file's `guardrails` and `interceptors` may list (COR-1877). A
   * file that lists an id these do not hold is `invalid` with `reference-unresolved`. Omitted,
   * nothing is contributed, so a file that lists any is invalid.
   */
  readonly contributions?: AgentContributions | undefined;
  /**
   * COR-2120 — the owner's guardrail files, ready, as they are now: a file that lists one by its
   * stem has it laid over the plugin guardrails. Read on every scan and every write, so an edit
   * reaches the files that name it (the catalog is revalidated when the guardrail files change).
   * Omitted, a file lists plugin guardrails only.
   */
  readonly ownerGuardrails?: (() => readonly OwnerGuardrailCopy[]) | undefined;
  /**
   * The executable skills a file’s `skills` draws on (COR-1975). Omitted, no skill can be
   * granted, and a file that lists one has no skills.
   */
  readonly skills?: AgentFileSkills | undefined;
  /** Where watcher and scan failures are reported. */
  readonly diagnose: (message: string, cause: unknown) => void;
  /** Where the last editor of each revision is kept (COR-3421). Omit for one kept in memory. */
  readonly definitionEditors?: DefinitionEditorStore | undefined;
  /**
   * Where the revision record of each file agent lives (COR-1584). The Bureau's key-value store
   * when it has one, so the revision survives a restart and is shared by every process on the
   * store. Defaults to a store that lasts as long as the catalog.
   */
  readonly revisionStore?: ConditionalTextValueStore | undefined;
  /**
   * The durable saved-identifier change intents. A scan reads these before it
   * becomes visible, so a source that has temporarily published both names
   * still presents exactly one editable identity (COR-2428).
   */
  readonly renameStore?: AgentIdRenameStore | undefined;
  /**
   * The definition revisions of an agent that a retained run references (COR-1815), which the
   * pruning of saved versions must keep. Omitted, no revision is protected.
   */
  readonly retainedRevisions?: ((id: string) => Promise<ReadonlySet<number>>) | undefined;
  /**
   * The model policy now in force (COR-1980), read for every write. A write that names a model
   * the deployment or the Bureau layer forbids is refused `model-policy-denied` and writes
   * nothing. A scan never reads it: a file saved before the policy tightened stays listed and
   * editable, and the run that would use the model is what fails. Omitted, nothing is forbidden.
   */
  readonly modelPolicy?: (() => BureauModelPolicyOptions | undefined) | undefined;
  /**
   * What a step does when the model it runs on cannot do its file's `effort` (COR-1961),
   * for the run `runId` names, or for a step with no run id: `reject` fails the step and `degrade`
   * sends the lowered tier or none. Asked only on that path. Omitted, `reject`.
   */
  readonly effortFallbackMode?:
    ((runId: string | undefined) => Promise<'reject' | 'degrade'>) | undefined;
}

/** What the saved versions of file agents offer (COR-1815). */
export interface AgentFileVersions {
  /** The stored versions of `id`, newest revision first. Empty for an agent with none. */
  list(id: string): Promise<readonly AgentVersionRecord[]>;
  /**
   * Write the definition of the version of `id` at `revision` back through the writer, as a new
   * revision (and so a new version) saved by `options.savedBy`, if the file still hashes to
   * `options.expectedHash`. The version's `references` list is restored with the rest of the
   * definition, but a document is not: it is whatever the path names when the file is read
   * again, and the version's `referenceDigests` say what it was. `examples` are not restored
   * either: they stay as the file has them. Fails with `AgentFileError` `agent-version-not-found` when no
   * such version is stored, with `AgentFileConflictError` when the file has moved, and with
   * `AgentFileError` `unknown-model`, `unknown-tool`, `missing-reference` or
   * `reference-too-large` when the definition no longer resolves against the deployment, and with
   * `invalid-frontmatter` when it enables compaction and no summarizer is configured; each
   * writes nothing. Restoring the definition the file already has
   * writes nothing and returns the file's current hash.
   */
  restore(
    id: string,
    revision: number,
    options: { readonly expectedHash: string } & AgentFileSaveOptions,
  ): Promise<AgentFileWriteResult>;
}

export interface AgentFileCatalog extends AgentFileWriter {
  /** The saved versions of the file agents (COR-1815). */
  readonly versions: AgentFileVersions;
  /**
   * COR-3421 — who last edited the file agent `id` as it is now, or its revision `revision` (which
   * reads as unknown unless it was recorded for `hash`, when one is given).
   */
  editorOf(id: string, revision?: number, hash?: string): Promise<DefinitionEditor>;
  /**
   * COR-3235 — the file agents that are not ready to a caller from whom `hides` withholds rows, and
   * why. An agent on a withheld Worker is listed whatever its Worker can do now (COR-3670), so the
   * caller can't tell a Worker somebody else paired from one that doesn't exist.
   */
  problemsSeenBy(hides: HiddenModel): ReadonlyMap<string, AgentFileProblem>;
  /**
   * COR-3670 — the agent whose Worker keeps `id` from starting (`id` itself, or one below it) and
   * the sentence its listing shows a caller from whom `hides` withholds rows.
   */
  workerProblemOf(id: string, hides?: HiddenModel): WorkerAgentProblem | undefined;
  /** COR-3670 — the paired Worker `id` runs on, as its file is now. */
  workerChoiceOf(id: string): AgentWorkerChoice | undefined;
  /**
   * COR-3421 — records who changed `id`'s identifier, while the file still hashes to `hash`.
   * `renamerOf` is asked for whoever changed it having read these documents (COR-3670).
   */
  recordRenamer(
    id: string,
    hash: string,
    renamerOf: (
      read: readonly AgentReferenceDigest[],
    ) => Promise<StoredDefinitionEditor | undefined>,
  ): Promise<void>;
  /**
   * COR-3670 — the documents of `id` when a change that sends only a part of the file at `hash` may
   * name `editor` its author, or `undefined`. Where a Worker runs only its owner's words that is only
   * who is recorded for the file and those documents as they are.
   */
  documentsSavedBy(
    id: string,
    editor: StoredDefinitionEditor | undefined,
    hash: string,
  ): Promise<readonly AgentReferenceDigest[] | undefined>;
  /**
   * COR-3736 — what a change of identifier to `id` leaves for a person to do, as `update` says it: a
   * `warning` while the file holds text that nobody has read and saved here.
   */
  renameWarning(id: string): Promise<Pick<AgentFileWriteResult, 'warning'>>;
  /** Every file in the directory that is an agent file, ready or invalid, by identifier. */
  list(): readonly AgentListing[];
  /**
   * One file agent as it is on disk now: its state and problem, its hash, its exact text, and
   * its parsed definition. `undefined` when the catalog lists no file with that identifier. The
   * hash, the text, the state, and the revision all describe the same bytes: a file changed since
   * the last scan is settled first. `reader` is the person who reads it: each of its documents says
   * whether it changed since they last saved the agent (COR-3670).
   */
  detail(id: string, reader?: string): Promise<AgentFileDetail | undefined>;
  /** The deployment's tool catalog, by name, as an agent file may name its tools. */
  tools(): readonly AgentToolDescription[];
  /** The agent for a file whose state is `ready`. */
  find(id: string): AnyRunnableAgent | undefined;
  /**
   * Builds an agent from `definition` as `create` would, and writes nothing (COR-1911): the same
   * serialization, size limit, frontmatter schema and deployment checks (reserved names, the model,
   * the tools, `approvals`, compaction, skill grants), so a definition that would not load as a file is
   * refused with the same field-named {@link AgentFileError} and one that would is built. The
   * agent is not in the catalog, is not tied to a file or a snapshot, and exists only as long as
   * the caller holds it. `id` names the agent in the run records it makes; it is not checked as a
   * file identifier, because no file is named for it. A definition that lists `references` is
   * refused (`references`), since the documents are read from beside a file and there is none. With
   * `stricterThan`, a definition looser than its tools' defaults, the levels `saved` for them
   * included, is refused with an `ApprovalLooseningError`. A definition that names a Worker is
   * judged as `create` judges it, for a caller from whom `hides` withholds rows (COR-3670).
   */
  ephemeral(
    id: string,
    definition: AgentFileDefinitionInput,
    stricterThan?: { readonly saved: SavedToolLevels | undefined },
    hides?: HiddenModel,
  ): AnyRunnableAgent;
  /** Rescan the directory; resolves once the catalog reflects it. */
  refresh(): Promise<void>;
  /**
   * Check every file again against the deployment as it is now, whether or not the model catalog
   * changed, and resolve once the catalog reflects it. The Bureau calls it when the summarizer
   * setting changes, which turns the files that enable compaction valid or invalid. A rescan
   * keeps a file's revision when the file did not change.
   */
  revalidate(): Promise<void>;
  /** When the directory was last scanned and the message of that scan's error (COR-1731). */
  health(): DefinitionScannerHealth;
  /** Called after every rescan that added, changed, or removed an agent. Returns its unsubscribe. */
  onChange(listener: (change: AgentCatalogChange) => void): () => void;
  /**
   * Rebuild the agent a run recorded, from its snapshot, resolving the model and tools afresh. The
   * agent reports `revision`, the definition revision the run recorded (a snapshot is keyed by
   * content, so one snapshot can have been several revisions), or 1 when the caller has none, in
   * which case its binding records none either. `resolvedModel` is the run's own pin
   * (`AgentRunReference.resolvedModel`, COR-2152): the agent is built on that `<provider>/<model>`,
   * whatever the authored `model` now names. Without one, the authored string resolves today.
   */
  agentFromSnapshot(
    snapshot: AgentSnapshot,
    revision?: number,
    resolvedModel?: string,
  ): AnyRunnableAgent;
  /** Stop watching and wait for a scan in flight. */
  close(): Promise<void>;
}

interface FileEntry {
  readonly id: string;
  readonly hash: string | undefined;
  readonly revision: number;
  readonly definition?: AgentFileDefinition;
  /** The model the file named, resolved, kept so the agent can be rebuilt at another revision. */
  readonly descriptor?: BackendDescriptor;
  readonly agent?: AnyRunnableAgent;
  /**
   * The identity hash `agent` was built at, set only for a file with references: `hash`, folded
   * with the digest of each document read. A file without references has none, and its identity
   * is `hash`.
   */
  readonly identity?: string;
  /** The documents `agent` was given, for a file with references. */
  readonly documents?: readonly AgentReferenceDocument[];
  /**
   * COR-2120 — the owner guardrails the file names, as copied when it was evaluated: what `agent`
   * was built with and what `identity` folds in. Empty or absent for a file that names none.
   */
  readonly guardrails?: readonly OwnerGuardrailCopy[];
  /** The revision `agent` was built at; this is not `revision`, which is the model catalog's. */
  readonly definitionRevision?: number;
  readonly problem?: AgentFileProblem;
  /** COR-3670 — who saved the content of a file that names a Worker, when somebody did. */
  readonly author?: string | undefined;
  /**
   * COR-3670 — set when `problem` is about something beside the file, its Worker or an agent it
   * hands work to: the entry without that problem, which the next scan judges again.
   */
  readonly judged?: FileEntry;
}

/** The catalog row a file's `<provider>/<model-or-alias>` names, or why none does. */
/**
 * COR-2152 — the catalog row a snapshot pinned (`<provider>/<model>`, the provider's own model
 * name), matched by that name and never through an alias, or a problem naming the pin.
 */
function pinnedRow(
  pinned: string,
  descriptors: readonly BackendDescriptor[],
): BackendDescriptor | AgentFileProblem {
  const separator = pinned.indexOf('/');
  const provider = pinned.slice(0, separator);
  const name = pinned.slice(separator + 1);
  const found =
    separator <= 0
      ? undefined
      : descriptors.find(
          (row) => row.provider === provider && row.model === name && isOfferedCatalogRow(row),
        );
  return (
    found ?? {
      code: 'unknown-model',
      message: `The model "${pinned}" the run started on is no longer in the model catalog.`,
    }
  );
}

export function resolveModelDescriptor(
  model: string,
  descriptors: readonly BackendDescriptor[],
): BackendDescriptor | AgentFileProblem {
  const separator = model.indexOf('/');
  if (separator <= 0 || separator === model.length - 1) {
    return {
      code: 'unknown-model',
      message: `The model "${model}" must be written <provider>/<model>.`,
    };
  }
  const provider = model.slice(0, separator);
  const name = model.slice(separator + 1);
  const found = descriptors.find(
    (descriptor) =>
      descriptor.provider === provider &&
      isOfferedCatalogRow(descriptor) &&
      (descriptor.model === name || descriptor.aliases.some((alias) => alias.alias === name)),
  );
  if (found !== undefined) return found;
  // A row that only decides is in the catalog but is not one an agent can run on, which is a
  // different answer from a model the catalog does not hold.
  const decisionOnly = descriptors.find(
    (descriptor) =>
      descriptor.provider === provider &&
      descriptor.lifecycle !== 'retired' &&
      descriptor.decisions?.only === true &&
      (descriptor.model === name || descriptor.aliases.some((alias) => alias.alias === name)),
  );
  return {
    code: 'unknown-model',
    message:
      decisionOnly === undefined
        ? `The model "${model}" is not in the deployment's model catalog.`
        : `The model "${model}" only decides: it answers decision requests and cannot run an agent.`,
  };
}

/**
 * The catalog rows a file agent allows: the rows its `models` entries name, in the order listed
 * and without repeats, or every row that is not retired when it lists none. An entry the catalog
 * does not hold is left out; it is not an error.
 */
export function allowedDescriptorsOfFileAgent(
  models: readonly string[] | undefined,
  descriptors: readonly BackendDescriptor[],
): BackendDescriptor[] {
  if (models === undefined) return descriptors.filter(isOfferedCatalogRow);
  const rows: BackendDescriptor[] = [];
  for (const entry of models) {
    const resolved = resolveModelDescriptor(entry, descriptors);
    if (!isProblem(resolved) && !rows.includes(resolved)) rows.push(resolved);
  }
  return rows;
}

function isProblem(value: BackendDescriptor | AgentFileProblem): value is AgentFileProblem {
  return 'code' in value && 'message' in value && !('provider' in value);
}

function sameSignature(left: FileEntry, right: FileEntry): boolean {
  return (
    left.hash === right.hash &&
    left.identity === right.identity &&
    left.problem?.code === right.problem?.code &&
    // A problem that names another path (a second missing reference) is a change a listener hears.
    left.problem?.message === right.problem?.message &&
    left.definitionRevision === right.definitionRevision
  );
}

/** How many times `detail` settles a file that changed under it before it serves the read as it is. */
const DETAIL_SETTLE_ATTEMPTS = 3;

/** Whether `entry` is a file whose references are read on every scan. */
function hasReferences(entry: FileEntry): boolean {
  return (
    entry.hash !== undefined &&
    entry.descriptor !== undefined &&
    entry.definition?.references !== undefined &&
    entry.definition.references.length > 0
  );
}

/** What restoring a version that was never stored is refused with. */
export function unknownAgentVersion(id: string, revision: number): AgentFileError {
  return new AgentFileError(
    'agent-version-not-found',
    `Agent "${id}" has no stored version ${revision}.`,
  );
}

export function createAgentFileCatalog(options: AgentFileCatalogOptions): AgentFileCatalog {
  const owner = ownerOrLocal(undefined);
  /** COR-2120 — the owner's guardrail files as they are now, by the stem a file lists them by. */
  const ownerGuardrailsNow = (): ReadonlyMap<string, OwnerGuardrailCopy> =>
    new Map((options.ownerGuardrails?.() ?? []).map((copy) => [copy.id, copy]));
  /**
   * What a file's `guardrails` and `escalations` resolve against: the plugins' contributions with
   * the owner's guardrails laid over them, which are `guardrails` (an agent built or checked from a
   * snapshot) or, left out, the owner's files as they are now.
   */
  const contributionsFor = (guardrails?: readonly OwnerGuardrailCopy[]): AgentContributions =>
    withOwnerGuardrails(options.contributions ?? NO_AGENT_CONTRIBUTIONS, [
      ...(guardrails ?? ownerGuardrailsNow().values()),
    ]);
  /** The documents read last, by path, so a reading that finds one unchanged does not fetch it. */
  const referenceCache: ReferenceCache = new Map();
  /**
   * What the scanner compares an entry's deployment state with. It rises when the model catalog's
   * revision moves and when {@link AgentFileCatalog.revalidate} is called, so a change the model
   * catalog does not carry (the summarizer setting) still re-evaluates every file.
   */
  let validationEpoch = 0;
  let seenCatalogRevision = options.models.catalog().revision;
  const workerRevision = () => options.workerFileAgents?.revision() ?? 0;
  let seenWorkerRevision = workerRevision();
  function deploymentRevision(): number {
    const current = options.models.catalog().revision;
    const workers = workerRevision();
    if (current !== seenCatalogRevision || workers !== seenWorkerRevision) {
      seenCatalogRevision = current;
      seenWorkerRevision = workers;
      validationEpoch += 1;
    }
    return validationEpoch;
  }
  const revisionRecords = options.revisionStore ?? textValueStore(new MemoryStorage());
  const revisions = createAgentRevisionStore({ store: revisionRecords });
  const versionStore = createAgentVersionStore({ store: revisionRecords });
  /**
   * Who is saving a file through the writer, by identifier and the hash its bytes will have, from
   * before the bytes reach the source until the write has settled. The scan that raises the
   * revision reads it to name the saver on the version; a hash with no entry was written outside
   * the writer.
   */
  const savers = new Map<string, { readonly savedBy: string; readonly textUnread: boolean }>();
  /**
   * The last record this catalog read or wrote for each identifier: what a file keeps while its
   * record cannot be read or written, and what an agent is first built at before a scan settles it.
   */
  const recorded = new Map<string, AgentRevisionRecord>();
  /** The files whose record could not be read or written, by the hash they last failed at. */
  const failedAt = new Map<string, string>();
  /**
   * The files whose write was deferred, by every record hash this catalog has deferred against
   * since it last adopted or wrote a record. A record that alternates between two hashes buys two
   * deferrals, not one per alternation.
   */
  const deferredAgainst = new Map<string, Set<string>>();
  /**
   * Names that are temporarily resolved through a durable saved-ID change.
   * This is replaced as one scan settles, never while callers are reading the
   * catalog, so `find` stays synchronous like every other catalog lookup.
   */
  let publishedRenameView: {
    readonly entries: ReadonlyMap<string, FileEntry>;
    readonly aliases: ReadonlyMap<string, string>;
  } = { entries: new Map(), aliases: new Map() };

  function toListing(entry: FileEntry): AgentListing {
    const ready = entry.problem === undefined;
    const plugin = pluginOfListing(entry.id, entry.problem);
    return {
      id: entry.id,
      source: 'file',
      ...(entry.definition?.codex === undefined ? {} : { runtime: 'codex' }),
      state: ready ? 'ready' : 'invalid',
      name: entry.definition?.name ?? entry.id,
      description: entry.definition?.description ?? null,
      a2a: ready && entry.definition?.a2a === true,
      owner,
      ...(entry.hash === undefined ? {} : { definitionHash: entry.hash }),
      ...(!ready || entry.definitionRevision === undefined
        ? {}
        : { definitionRevision: entry.definitionRevision }),
      ...(entry.problem === undefined ? {} : { problem: entry.problem }),
      ...(plugin === undefined ? {} : { plugin }),
    };
  }

  function missingTools(names: readonly string[]): string[] {
    return names.filter(
      (name) => !Object.hasOwn(options.tools, name) && options.unavailableTools?.has(name) !== true,
    );
  }

  /** COR-2236 — the tools of `names` that a disabled plugin contributes, so no catalog holds them yet. */
  function unavailablePluginTools(names: readonly string[]): string[] {
    return names.filter(
      (name) => !Object.hasOwn(options.tools, name) && options.unavailableTools?.has(name) === true,
    );
  }

  /**
   * The skills `definition` newly grants that the deployment cannot grant, as a problem (COR-1975).
   * Asked by a write and never by a scan: a file keeps loading when a source stops being trusted
   * after the grant, and the skill client refuses the skill when a run asks for it. A skill the file
   * already lists (`before`) is not a new grant, so an edit that keeps it is not refused for it.
   */
  function checkSkillGrants(
    definition: AgentFileDefinition,
    before: AgentFileDefinition | undefined,
  ): AgentFileProblem | undefined {
    const held = new Set(before?.skills ?? []);
    const catalog = options.skills?.catalog();
    const issues = (definition.skills ?? []).flatMap((name, index) => {
      if (held.has(name)) return [];
      const message = skillGrantRefusal(name, catalog);
      return message === undefined ? [] : [{ path: `skills.${index}`, message, reference: name }];
    });
    if (issues.length === 0) return undefined;
    return {
      code: 'skill-not-grantable',
      message: `The definition cannot grant ${issues.map((issue) => issue.message).join('; ')}.`,
      issues,
    };
  }

  /**
   * The models of `definition` the model policy forbids, as a problem (COR-1980): `model` and each
   * entry of `models`, resolved as a run resolves them, so an alias is judged by the row it names.
   * Asked by a write and never by a scan, for the reason {@link checkSkillGrants} is. An entry the
   * catalog does not hold is left to the checks that already refuse it. There is no grandfathering:
   * an edit that keeps a forbidden model is refused, since the file would otherwise be re-saved
   * with a model no run of it could use.
   */
  function checkModelPolicy(
    definition: AgentFileDefinition,
    codexDescriptor?: BackendDescriptor,
  ): AgentFileProblem | undefined {
    const policy = options.modelPolicy?.();
    if (policy === undefined) return undefined;
    const descriptors = options.models.catalog().descriptors;
    const entries = [
      { path: 'model', model: definition.model },
      ...(definition.models ?? []).map((model, index) => ({ path: `models.${index}`, model })),
    ];
    const issues: Array<{ path: string; message: string; reference: string }> = entries.flatMap(
      ({ path, model }) => {
        const resolved = codexDescriptor ?? resolveModelDescriptor(model, descriptors);
        if (isProblem(resolved)) return [];
        const denial = modelPolicyDenialOf(resolved, policy);
        if (denial === undefined) return [];
        return [
          {
            path,
            message: `"${model}" is forbidden by the ${denial.layer} model policy (${denial.reason})`,
            reference: model,
          },
        ];
      },
    );
    // COR-1996: a file that compacts summarizes with the deployment's summarizer, so a summarizer
    // the policy forbids would fail its first compaction. No summarizer is the scan's own check.
    if (definition.compaction?.enabled === true) {
      const summarizer = options.models.summarizer();
      const denial = summarizer === undefined ? undefined : modelPolicyDenialOf(summarizer, policy);
      if (summarizer !== undefined && denial !== undefined) {
        const name = `${summarizer.provider}/${summarizer.model}`;
        issues.push({
          path: 'compaction',
          message: `Compaction needs the summarizer model "${name}", which the ${denial.layer} model policy forbids (${denial.reason}). Set the context.summarizerModel setting to another model, or turn compaction off.`,
          reference: name,
        });
      }
    }
    if (issues.length === 0) return undefined;
    return {
      code: 'model-policy-denied',
      message: `The definition cannot be used: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
      issues,
    };
  }

  /**
   * Whether the default model of `definition` can do its `effort` (COR-1961): the tier must
   * be one of the row's `effort.portable`, the tiers it takes unchanged. Asked by a write and never
   * by a scan, for the reason {@link checkModelPolicy} is: the catalog can change without the file,
   * and a file left over a tier its model has since lost still runs, answered by the run's own
   * check. A model the catalog does not hold is left to the checks that already refuse it.
   */
  function checkDefaultEffort(definition: AgentFileDefinition): AgentFileProblem | undefined {
    const effort = definition.effort;
    if (effort === undefined) return undefined;
    const resolved = resolveModelDescriptor(definition.model, options.models.catalog().descriptors);
    if (isProblem(resolved) || resolved.effort.portable.includes(effort)) return undefined;
    const tiers = resolved.effort.portable;
    const message = `The default effort "${effort}" is not one the model "${definition.model}" supports; it ${
      tiers.length === 0 ? 'supports no effort' : `supports ${tiers.join(', ')}`
    }.`;
    return {
      code: 'effort-not-supported',
      message,
      issues: [{ path: 'effort', message, reference: definition.model }],
    };
  }

  /** The skills of `definition` as a run's `createAgent` option: none for a file that grants none. */
  function fileAgentSkills(definition: AgentFileDefinition): { readonly skills?: AgentSkills } {
    const hostSkills = options.skills;
    const allowedSkills = definition.skills;
    if (hostSkills === undefined || allowedSkills === undefined || allowedSkills.length === 0) {
      return {};
    }
    return {
      skills: {
        // The catalog is read per run, not per build: discovery can replace it at any time without
        // the file changing, and a rescan would not rebuild this agent for that.
        composeRun(run) {
          const catalog = hostSkills.catalog();
          if (catalog === undefined) return run.toolbox;
          return createAgentSkills({
            catalog,
            currentCatalog: () => hostSkills.catalog() ?? catalog,
            allowedSkills,
            loadArtifact: hostSkills.loadArtifact,
            events: hostSkills.events,
          }).composeRun(run);
        },
      },
    };
  }

  /**
   * COR-3660 — the first tool of `definition` that this kind of host never offers, as a problem. It
   * is asked before anything else, because no other change to the file or the setup helps, and a
   * write is refused for it too.
   */
  function checkUnsupportedTools(definition: AgentFileDefinition): AgentFileProblem | undefined {
    const unsupported = options.unsupportedTools ?? {};
    for (const name of definition.tools) {
      const refusal = Object.hasOwn(unsupported, name) ? unsupported[name] : undefined;
      if (refusal === undefined || Object.hasOwn(options.tools, name)) continue;
      return {
        code: 'unavailable-on-host',
        message: refusal.reason,
        issues: [{ path: 'tools', message: refusal.remedy, reference: name }],
      };
    }
    return undefined;
  }

  function resolveCodex(definition: AgentFileDefinition) {
    const resolved = options.codexFileAgent?.(definition);
    // A host that never runs Codex says so whatever else the file holds.
    if (resolved !== undefined && 'code' in resolved && resolved.code === 'unavailable-on-host')
      return resolved;
    if (
      definition.tools.length > 0 ||
      definition.models !== undefined ||
      definition.effort !== undefined ||
      definition.skills !== undefined ||
      definition.children !== undefined ||
      definition.compaction !== undefined ||
      definition.limits !== undefined ||
      definition.guardrails !== undefined ||
      definition.escalations !== undefined ||
      definition.interceptors !== undefined ||
      definition.approvals !== undefined ||
      definition.a2a
    ) {
      return {
        code: 'invalid-frontmatter',
        message: 'Codex agents cannot use Operative tools, limits, or policies.',
      } satisfies AgentFileProblem;
    }
    return (
      resolved ??
      ({
        code: 'needs-setup',
        message: 'Codex is unavailable on this host.',
      } satisfies AgentFileProblem)
    );
  }

  /**
   * A Codex agent's row or its problem. A write that keeps the payer the file or its source names is
   * accepted while Codex uses the other one, if it names a model that payer had or Codex lists
   * (COR-3265). Nothing else is excused: the other checks of the write still run on the row.
   */
  function checkCodex(
    definition: AgentFileDefinition,
    kept: KeptCodexPayer | undefined,
  ): { readonly descriptor: BackendDescriptor } | { readonly problem: AgentFileProblem } {
    const resolved = resolveCodex(definition);
    if (!('code' in resolved)) return { descriptor: resolved.descriptor };
    if (!isCodexPayerRefusal(resolved)) return { problem: resolved };
    const { unusedPayer, ...problem } = resolved;
    const { descriptor, modelListed } = unusedPayer;
    // The source's own row is what the caller must be able to read, whatever model the copy names.
    const accepted =
      kept !== undefined &&
      kept.billing === definition.codex?.billing &&
      (kept.model === definition.model || modelListed) &&
      kept.hides?.({
        provider: descriptor.provider,
        model: kept.model.slice(kept.model.indexOf('/') + 1),
      }) !== true;
    return accepted ? { descriptor } : { problem };
  }

  /** COR-3670 — what `definition` says that an agent on a Worker can't, at each key. */
  function checkWorker(definition: AgentFileDefinition): AgentFileProblem | undefined {
    const shape = workerShapeIssues(definition);
    const issues = shape.length > 0 ? shape : unsupportedWorkerSettings(definition);
    if (issues.length === 0) return undefined;
    return {
      code: 'invalid-frontmatter',
      message: issues
        .map(({ path, message }) => (shape.length > 0 ? `${path}: ${message}` : message))
        .join(' '),
      issues,
    };
  }

  /**
   * Refuses a write or a try whose Worker can't take it (COR-3670): a setting a Worker can't have,
   * and, unless the choice is the one the file holds, a Worker this caller can't use now. A Worker
   * withheld from the caller is refused before anything about it is looked up.
   */
  function refuseWorkerWrite(definition: AgentFileDefinition, write: WorkerChoiceWrite): void {
    const unsupported = unsupportedWorkerSettings(definition);
    if (workerShapeIssues(definition).length === 0 && unsupported.length > 0) {
      throw new AgentFileError(
        'worker-setting-not-supported',
        unsupported.map((issue) => issue.message).join(' '),
        checkWorker(definition),
      );
    }
    const choice = workerChoiceOf(definition);
    if (choice === undefined) return;
    if (write.held !== undefined && sameWorkerChoice(write.held, definition)) return;
    const standing =
      write.byKey || write.hides?.(workerRowOf(choice)) === true
        ? 'worker-not-paired'
        : standingOf(definition);
    if (standing === undefined) return;
    throw new AgentFileError(
      standing,
      WORKER_STANDING_MESSAGES[standing],
      workerStandingProblem(standing),
    );
  }

  /** COR-3670 — why the Worker `definition` names can't be used by anybody now. */
  function standingOf(definition: AgentFileDefinition): WorkerStanding | undefined {
    const choice = workerChoiceOf(definition);
    if (choice === undefined) return undefined;
    return options.workerFileAgents === undefined
      ? 'worker-not-paired'
      : options.workerFileAgents.standing(choice);
  }

  /**
   * `entry` as its Worker leaves it (COR-3670). A ready entry whose Worker can't be used loses its
   * agent and keeps everything else, its revision included: what a Worker can do now is no change to
   * the file, and must leave no trace of itself in the file's versions.
   */
  async function withStanding(scanned: FileEntry): Promise<FileEntry> {
    const entry = scanned.judged ?? scanned;
    const choice = entry.definition === undefined ? undefined : workerChoiceOf(entry.definition);
    if (entry.problem !== undefined || choice === undefined) return entry;
    const author = await authorOf(entry);
    const standing =
      standingOf(entry.definition!) ??
      (options.workerFileAgents?.runsWordsOf(choice, author) === true ? undefined : 'unsaved');
    if (standing === undefined) return { ...entry, author };
    const { agent: _agent, ...rest } = entry;
    return { ...rest, author, judged: entry, problem: workerStandingProblem(standing) };
  }

  /** COR-3670 — the person who saved `entry` as it is, or `undefined` when nobody did. */
  async function authorOf(entry: FileEntry): Promise<string | undefined> {
    const { id, hash, identity, definitionRevision } = entry;
    if (definitionRevision === undefined) return undefined;
    try {
      const key = definitionEditorKey('agent', id, definitionRevision);
      const editor = await editors.read(key, identity ?? hash);
      return editor?.by === 'person' ? editor.principal : undefined;
    } catch (error) {
      // Once the Bureau closes, its store may be gone, and nobody is left to start the agent.
      if (!closing) options.diagnose(`Could not read who saved agent file "${id}".`, error);
      return undefined;
    }
  }

  /** Whether `entry` is a file whose standing can change while its bytes don't (COR-3670). */
  function isOnWorker(entry: FileEntry): boolean {
    return entry.definition !== undefined && workerChoiceOf(entry.definition) !== undefined;
  }

  /** The model and the tools, which a snapshot is rebuilt against as much as a file is. */
  function checkResources(
    definition: AgentFileDefinition,
    /** A write accepts a file that names the tools of a disabled plugin; a scan lists it `needs-setup`. */
    acceptNeedsSetup = false,
    /** COR-2152 — the `<provider>/<model>` a snapshot pinned: it replaces what `definition.model` resolves to. */
    pinned?: string,
    /**
     * COR-2120 — the owner guardrails a snapshot copied, which replace the owner's files as they
     * are now. Left out, the files as they are now.
     */
    guardrails?: readonly OwnerGuardrailCopy[],
    /** COR-3265 — the payer a write keeps, as `checkCodex` takes it. */
    kept?: KeptCodexPayer,
  ): { readonly descriptor: BackendDescriptor } | { readonly problem: AgentFileProblem } {
    // First: nothing below may decide that an agent on a Worker runs somewhere else.
    const misplaced = checkWorker(definition);
    if (misplaced !== undefined) return { problem: misplaced };
    const unsupported = checkUnsupportedTools(definition);
    if (unsupported !== undefined) return { problem: unsupported };
    if (definition.codex !== undefined) return checkCodex(definition, kept);
    const worker = workerChoiceOf(definition);
    const descriptors = options.models.catalog().descriptors;
    const resolved =
      worker !== undefined
        ? workerDescriptorOf(worker)
        : pinned === undefined
          ? resolveModelDescriptor(definition.model, descriptors)
          : pinnedRow(pinned, descriptors);
    if (isProblem(resolved)) return { problem: resolved };
    if (definition.limits?.cost !== undefined && usdPricingOfRow(resolved) === undefined) {
      return {
        problem: {
          code: 'invalid-frontmatter',
          message: `The model "${definition.model}" has no price in US dollars in the model catalog, so the file's limits.cost could not be enforced. Use a model that has one, or remove limits.cost.`,
          issues: [
            {
              path: 'limits.cost',
              message: `"${definition.model}" has no price in US dollars in the model catalog`,
            },
          ],
        },
      };
    }
    const missing = missingTools(definition.tools);
    if (missing.length > 0) {
      return {
        problem: {
          code: 'unknown-tool',
          message: `The tools ${missing.map((name) => `"${name}"`).join(', ')} are not in the deployment's tool catalog.`,
          issues: missing.map((name) => ({
            path: 'tools',
            message: `"${name}" is not a registered tool`,
            reference: name,
          })),
        },
      };
    }
    const waiting = acceptNeedsSetup ? [] : unavailablePluginTools(definition.tools);
    if (waiting.length > 0) {
      return {
        problem: {
          code: 'needs-setup',
          message: `The tools ${waiting.map((name) => `"${name}"`).join(', ')} belong to a plugin that is disabled. Enable the plugin to run this agent.`,
          issues: waiting.map((name) => ({
            path: 'tools',
            message: `"${name}" is a tool of a disabled plugin`,
            reference: name,
          })),
        },
      };
    }
    const unlisted = Object.keys(definition.approvals ?? {}).filter(
      (name) => !definition.tools.includes(name),
    );
    if (unlisted.length > 0) {
      return {
        problem: {
          code: 'unknown-approval-tool',
          message: `approvals names ${unlisted.map((name) => `"${name}"`).join(', ')}, which the file's tools do not list. Add the tool to tools, or remove its approvals entry.`,
          issues: unlisted.map((name) => ({
            path: `approvals.${name}`,
            message: `"${name}" is not in tools`,
          })),
        },
      };
    }
    const contributions = contributionsFor(guardrails);
    const unresolved = unresolvedContributions(definition, contributions);
    if (unresolved.length > 0) {
      return {
        problem: {
          code: 'reference-unresolved',
          message: `The definition lists ${unresolved.map((issue) => issue.message).join('; ')}. A guardrail or interceptor is listed as plugin:name; check that the plugin is loaded, or remove the entry.`,
          issues: unresolved,
        },
      };
    }
    const refusedConfigurations = refusedGuardrailConfigurations(definition, contributions);
    if (refusedConfigurations.length > 0) {
      return {
        problem: {
          code: 'invalid-guardrail-configuration',
          message: `The definition configures a guardrail in a way it refuses: ${refusedConfigurations.map((issue) => issue.message).join('; ')}.`,
          issues: refusedConfigurations,
        },
      };
    }
    return { descriptor: resolved };
  }

  /** The checks that need the deployment, shared by a scan and a write. */
  function checkDeployment(
    id: string,
    definition: AgentFileDefinition,
    acceptNeedsSetup = false,
    /** COR-2120 — the owner guardrails to resolve against, as `checkResources` takes them. */
    guardrails?: readonly OwnerGuardrailCopy[],
    /** COR-3265 — the payer a write keeps, as `checkCodex` takes it. */
    kept?: KeptCodexPayer,
  ): { readonly descriptor: BackendDescriptor } | { readonly problem: AgentFileProblem } {
    if (options.reservedIdentifiers.has(id) || id === RESERVED_DEFAULT_AGENT_IDENTIFIER) {
      return {
        problem: {
          code: 'shadows-code-agent',
          message: `"${id}" is the name of a code-defined agent, so a file cannot be that agent.`,
        },
      };
    }
    const resources = checkResources(definition, acceptNeedsSetup, undefined, guardrails, kept);
    if ('problem' in resources) return resources;
    if (definition.compaction?.enabled === true && options.models.summarizer() === undefined) {
      const message =
        'Compaction is enabled, but the deployment has no summarizer model. Set the context.summarizerModel setting to a model in the catalog, or turn compaction off.';
      return {
        problem: {
          code: 'invalid-frontmatter',
          message,
          issues: [{ path: 'compaction', message }],
        },
      };
    }
    return resources;
  }

  /**
   * COR-3235 — the ready file agents a caller from whom `hides` withholds rows may not see as ready,
   * each with what is wrong with it over the rows that caller reads: the problem a file naming a
   * model the catalog lacks has.
   */
  function problemsSeenBy(
    hides: HiddenModel,
    scan: ReadonlyMap<string, FileEntry> = publishedRenameView.entries,
  ): Map<string, AgentFileProblem> {
    const descriptors = options.models.catalog().descriptors;
    const seen = descriptors.filter((row) => !hides(row));
    const entries = [...scan.values()];
    const ready = entries.filter(
      (entry) => entry.problem === undefined && entry.definition !== undefined,
    );
    const problems = new Map<string, AgentFileProblem>();
    for (const { id, definition, problem, judged } of entries) {
      const choice = definition === undefined ? undefined : workerChoiceOf(definition);
      if (choice === undefined || (problem !== undefined && judged === undefined)) continue;
      if (hides(workerRowOf(choice))) {
        problems.set(id, workerStandingProblem('worker-not-paired'));
      }
    }
    for (const { id, definition } of ready) {
      if (isWorkerModel(definition!.model)) continue;
      const resolved =
        definition!.codex === undefined
          ? resolveModelDescriptor(definition!.model, seen)
          : undefined;
      if (
        resolved !== undefined &&
        isProblem(resolved) &&
        !isProblem(resolveModelDescriptor(definition!.model, descriptors))
      ) {
        problems.set(id, resolved);
      }
    }
    const problemOf = (id: string) => problems.get(id) ?? scan.get(id)?.problem;
    // A parent of an agent that is not ready is not ready either, however far up.
    for (let found = problems.size > 0; found;) {
      found = false;
      const remaining = ready.filter((entry) => !problems.has(entry.id));
      for (const { id, definition } of remaining) {
        const problem = childAgentsProblem(id, definition!, remaining, problemOf);
        if (problem === undefined) continue;
        problems.set(id, problem);
        found = true;
      }
    }
    // A parent that names two agents names each that is not ready, so one it already named for
    // another reason is told again over what this caller finds.
    if (problems.size > 0) {
      const found = ready.filter((entry) => !problems.has(entry.id));
      for (const { id, definition, problem } of entries) {
        if (definition === undefined || !isChildAgentsProblem(problem)) continue;
        const seenProblem = childAgentsProblem(id, definition, found, problemOf);
        if (seenProblem !== undefined) problems.set(id, seenProblem);
      }
    }
    return problems;
  }

  function workerProblemOf(id: string, hides?: HiddenModel): WorkerAgentProblem | undefined {
    const { entries } = publishedRenameView;
    const seen = hides === undefined ? undefined : problemsSeenBy(hides);
    const asked = new Set<string>();
    const look = (name: string): WorkerAgentProblem | undefined => {
      const entry = entries.get(name);
      if (entry?.definition === undefined || asked.has(name)) return undefined;
      asked.add(name);
      const problem = seen?.get(name) ?? entry.problem;
      if (problem === undefined) return undefined;
      if (isOnWorker(entry)) {
        // A file that is invalid for another reason starts as any invalid file does.
        const standing = entry.judged !== undefined || seen?.has(name) === true;
        return standing ? { agentName: name, message: problem.message } : undefined;
      }
      if (!isChildAgentsProblem(problem)) return undefined;
      for (const child of entry.definition.children ?? []) {
        const found = look(child);
        if (found !== undefined) return found;
      }
      // Every helper is ready, and this file is what one of their Workers waits for.
      return isUnsavedProblem(problem) ? { agentName: name, message: problem.message } : undefined;
    };
    return look(id);
  }

  /**
   * COR-3670 — what a rescan changed for a caller from whom `hides` withholds rows, or `undefined`
   * for nothing. A Worker withheld from them reads as one that doesn't exist before the rescan and
   * after it, so what it can do now, or who saved its file, is no change to them.
   */
  function changeSeenBy(
    hides: HiddenModel,
    before: ReadonlyMap<string, FileEntry>,
    after: ReadonlyMap<string, FileEntry>,
    { added, removed }: Pick<AgentCatalogChange, 'added' | 'removed'>,
  ): AgentCatalogChange | undefined {
    const seen = (entries: ReadonlyMap<string, FileEntry>) => {
      const problems = problemsSeenBy(hides, entries);
      return (entry: FileEntry): FileEntry => {
        const problem = problems.get(entry.id) ?? entry.problem;
        return problem === undefined ? entry : { ...entry, problem };
      };
    };
    const [was, is] = [seen(before), seen(after)];
    const changed = [...after.values()]
      .filter((entry) => {
        const earlier = before.get(entry.id);
        return earlier !== undefined && !sameSignature(was(earlier), is(entry));
      })
      .map(({ id }) => id);
    if (added.length + changed.length + removed.length === 0) return undefined;
    const rejected = [...added, ...changed].filter((id) => {
      const entry = after.get(id);
      return entry !== undefined && is(entry).problem !== undefined;
    });
    return { added, changed, removed, rejected };
  }

  /**
   * Validates the durable child-agent allowlist against code and ready file agents. `problemOf` says
   * why one of them isn't ready: while all that is missing is a helper's setup, nothing is wrong with
   * this file either, and it says what that helper waits for.
   */
  function childAgentsProblem(
    id: string,
    definition: AgentFileDefinition,
    entries?: Iterable<FileEntry>,
    problemOf?: (id: string) => AgentFileProblem | undefined,
  ): AgentFileProblem | undefined {
    const names = definition.children;
    if (names === undefined) return undefined;
    const available = new Set(options.reservedIdentifiers);
    for (const entry of entries ?? directoryWatcher?.entries().values() ?? []) {
      if (entry.id !== id && entry.problem === undefined) available.add(entry.id);
    }
    let waiting = 0;
    const issues = names.flatMap((name, index) => {
      if (name !== id && available.has(name)) return [];
      const problem = name === id ? undefined : problemOf?.(name);
      let message = `Agent "${name}" is not a code agent or ready file agent.`;
      if (name === id) message = `Agent "${id}" cannot dispatch itself.`;
      else if (problem?.code === 'needs-setup') {
        waiting += 1;
        message = `The helper "${name}" can't run now: ${problem.message}`;
      }
      return [{ path: `children.${index}`, message, reference: name }];
    });
    if (issues.length > 0 && waiting === issues.length) {
      return {
        code: 'needs-setup',
        message: issues.map((issue) => issue.message).join(' '),
        issues,
      };
    }
    return issues.length === 0
      ? undefined
      : {
          code: 'invalid-frontmatter',
          message: `The definition cannot dispatch ${issues.map((issue) => issue.message).join('; ')}.`,
          issues,
        };
  }

  /** What a run needs to compact its conversation, or nothing when the file does not ask for it. */
  function contextManagementOf(
    id: string,
    definition: AgentFileDefinition,
    descriptor: BackendDescriptor,
  ): { readonly contextManagement: ContextManagementOptions } | Record<string, never> {
    const { compaction } = definition;
    const maxTokens = descriptor.contextWindowTokens;
    if (compaction?.enabled !== true || !Number.isFinite(maxTokens) || maxTokens <= 0) return {};
    const percent = compaction.thresholdPercent ?? AGENT_COMPACTION_DEFAULT_THRESHOLD_PERCENT;
    return {
      contextManagement: {
        // The default model's window; a session switched to a smaller model leans on Operative's
        // overflow recovery.
        maxTokens,
        compactionThreshold: Math.floor((maxTokens * percent) / 100),
        onCompact: createFileAgentCompactor({
          agentId: id,
          diagnose: options.diagnose,
          summarizer: () => {
            const row = options.models.summarizer();
            if (row === undefined) return undefined;
            // COR-1996: read at each compaction, like the model policy at each step. It fails the
            // step, as any failed compaction does, and never skips: a skipped compaction would
            // hide that the summarizer is forbidden.
            const denial = modelPolicyDenialOf(row, options.modelPolicy?.());
            if (denial !== undefined) throw new ModelPolicyDeniedError(row, denial);
            return options.resolveGenerate(row);
          },
        }),
      },
    };
  }

  function optionalGuardrailAdditions(
    definition: AgentFileDefinition,
    guardrails: readonly OwnerGuardrailCopy[] | undefined,
  ): { readonly additionalGuardrails: GuardrailAdditions } | Record<string, never> {
    const additions = guardrailAdditionsOf(definition, contributionsFor(guardrails));
    return additions === undefined ? {} : { additionalGuardrails: additions };
  }

  function optionalInterceptors(
    definition: AgentFileDefinition,
  ): { readonly hooks: NonNullable<ReturnType<typeof interceptorsOf>> } | Record<string, never> {
    const hooks = interceptorsOf(definition, options.contributions ?? NO_AGENT_CONTRIBUTIONS);
    return hooks === undefined ? {} : { hooks };
  }

  /**
   * COR-3670 — the call of an agent on `choice`. A Bureau whose host has no Workers refuses at the
   * step, never at the build: a run recorded on such a host still loads, and says why it stopped.
   */
  function generateOnWorker(choice: AgentWorkerChoice): GenerateFunction {
    return (
      options.workerFileAgents?.generate(choice) ??
      (async () => {
        throw new NonRecoverablePolicyError(WORKER_STANDING_MESSAGES['worker-not-paired']);
      })
    );
  }

  function buildAgent(
    id: string,
    hash: string,
    definition: AgentFileDefinition,
    descriptor: BackendDescriptor,
    revision: number | undefined,
    documents: readonly AgentReferenceDocument[] = [],
    bind = true,
    /**
     * COR-2120 — the owner guardrails the agent is built with: copies it took when it was
     * evaluated, or a snapshot's. Left out, the owner's files as they are now.
     */
    guardrails?: readonly OwnerGuardrailCopy[],
  ): AnyRunnableAgent {
    if (definition.codex !== undefined) {
      const resolved = resolveCodex({
        ...definition,
        instructions: renderInstructions(definition.instructions.trim(), documents),
      });
      if ('code' in resolved) throw new Error(resolved.message);
      const runner = resolved.runner;
      const agent = createExternalAgent({
        name: id,
        description: definition.description ?? undefined,
        runner: {
          ...runner,
          async *runTurn(input) {
            const denial = modelPolicyDenialOf(descriptor, options.modelPolicy?.());
            if (denial !== undefined) throw new ModelPolicyDeniedError(descriptor, denial);
            yield* runner.runTurn(input);
          },
        },
      });
      if (bind) {
        fileAgentBindings.set(agent, {
          id,
          hash,
          definition,
          resolvedModel: `${descriptor.provider}/${descriptor.model}`,
          ...(documents.length === 0 ? {} : { referenceDocuments: documents }),
          ...(revision === undefined ? {} : { definitionRevision: revision }),
        });
      }
      return agent;
    }
    const tools: Record<string, Tool> = {};
    for (const name of definition.tools) {
      tools[name] = (Object.hasOwn(options.tools, name) ? options.tools[name] : undefined) as Tool;
    }
    const instructions = renderInstructions(definition.instructions.trim(), documents);
    const worker = workerChoiceOf(definition);
    const agent = createAgent({
      // The Bureau's own services: an agent rebuilt on every rescan must share its clock, not
      // mint a default instance and stamp its profile from the wall clock.
      runtime: options.runtime,
      name: id,
      ...(revision === undefined ? {} : { revision }),
      // COR-3670: an agent on a Worker has that Worker's one call and no other. Nothing it is built
      // with can reach a model here, and no tool of the host's joins its runs.
      ...(worker !== undefined
        ? {
            generate: createFixedFileAgentGenerate(descriptor, generateOnWorker(worker), () =>
              modelPolicyDenialOf(descriptor, options.modelPolicy?.()),
            ),
            runTools: false as const,
          }
        : {
            // COR-1559: a file agent is selectable. Its generate picks each step's model from that
            // step's steering, and its profile offers the models the file allows against the catalog
            // now.
            generate: createFileAgentGenerate({
              defaultGenerate: options.resolveGenerate(descriptor),
              defaultDescriptor: descriptor,
              allowed: () =>
                allowedDescriptorsOfFileAgent(
                  definition.models,
                  options.models.catalog().descriptors,
                ),
              resolveGenerate: options.resolveGenerate,
              costBudgeted: definition.limits?.cost !== undefined,
              // COR-1980: read at each step, so the policy as it is then binds a file saved before it.
              policyDenial: (row) => modelPolicyDenialOf(row, options.modelPolicy?.()),
              // COR-1961: the file's default effort, seeded per step against the row the step uses.
              defaultEffort: definition.effort,
              effortFallbackMode: options.effortFallbackMode,
            }),
            allowedCandidates: allowedDescriptorsOfFileAgent(
              definition.models,
              options.models.catalog().descriptors,
            ).map((row) => ({ provider: row.provider, model: row.model })),
          }),
      ...(definition.description === null ? {} : { description: definition.description }),
      ...(definition.card.length === 0 ? {} : { skillDescriptors: definition.card }),
      ...(instructions === '' ? {} : { instructions }),
      ...(Object.keys(tools).length === 0 ? {} : { tools }),
      ...fileAgentSkills(definition),
      // Built for each run (COR-1913): the hook is the agent's per-tool approval, and the secret
      // signs the approvals it raises, so a restart can still resolve one.
      toolboxOptions: (context) => {
        const runId = context?.runId;
        const rememberedTools = options.rememberedTools;
        return {
          // Only the agent's own tools: the toolbox also holds the tools Bureau adds to a run.
          policy: createToolApprovalHooks(definition.approvals, {
            // By the key the file declared each tool under, which `approvals` is keyed by too.
            tools,
            // A tool a person allowed for the rest of this chat skips its `on-changes` ask.
            ...(rememberedTools === undefined || runId === undefined
              ? {}
              : {
                  // A grant is the tool's id, version included, when the approvals are signed (the
                  // approval binds to that id), so a tool whose definition changed asks again
                  // (COR-1950). Unsigned approvals carry no id, so their grant is the name the tool
                  // is reported by, `plugin:tool` for a plugin's tool (COR-1879).
                  remembered: async (tool: { name: string; id: string }) => {
                    const granted = await rememberedTools(runId);
                    return granted.has(options.approvalSecret === undefined ? tool.name : tool.id);
                  },
                }),
          }),
          // COR-1915: the toolbox is built for this run, so its counters are the run's own. It
          // counts every call the run makes through it, the tools Bureau adds included.
          ...(definition.limits?.tools === undefined
            ? {}
            : { budget: toolboxBudgetOf(definition.limits.tools) }),
          ...(options.approvalSecret === undefined
            ? {}
            : { approvalSecret: options.approvalSecret }),
          ...(options.approvalNow === undefined ? {} : { approvalNow: options.approvalNow }),
          ...(options.secretResolver === undefined
            ? {}
            : { secretResolver: options.secretResolver }),
        };
      },
      // A call that asks parks the run on the approval: the answer comes from a person, not the
      // model, and a model that is told "action required" would only ask again.
      stopWhen: [stopWhen.pendingApproval(), stopWhen.noToolCalls()],
      // The default guardrail preset guards every agent; the plugin guardrails the file lists are
      // added to it (COR-1877), and so are the plugin interceptors to the agent's hook tier.
      ...optionalGuardrailAdditions(definition, guardrails),
      ...optionalInterceptors(definition),
      // COR-2524: every run is priced from the catalog, so it reports what it cost; only a
      // declared `limits.cost` also gives it a budget to stop on.
      // A Worker says no price, and a catalog row that shares its model's name must not lend it one.
      ...(worker !== undefined
        ? {}
        : definition.limits?.cost === undefined
          ? costEstimationOptions(
              descriptor,
              allowedDescriptorsOfFileAgent(
                definition.models,
                options.models.catalog().descriptors,
              ),
            )
          : costBudgetOptions(
              definition.limits.cost,
              descriptor,
              allowedDescriptorsOfFileAgent(
                definition.models,
                options.models.catalog().descriptors,
              ),
            )),
      ...(definition.limits?.steps === undefined ? {} : { maximumSteps: definition.limits.steps }),
      ...contextManagementOf(id, definition, descriptor),
      ...(definition.retry === undefined
        ? {}
        : {
            retry: {
              attempts: definition.retry.attempts,
              delay: definition.retry.delayMilliseconds ?? 0,
              jitter: definition.retry.jitter ?? false,
              shouldRetry: shouldRetryProviderError,
            },
          }),
    }) as AnyRunnableAgent;
    if (definition.compaction?.enabled === true) bindCompactionToRuns(agent);
    if (definition.limits?.cost !== undefined) {
      fileAgentCostBudgets.set(agent, {
        budget: definition.limits.cost,
        models: definition.models,
      });
    }
    // An agent that is not tied to a file (`ephemeral`) has no binding, so a run of it records no
    // snapshot and no hash: nothing about it outlives the run's own records.
    if (bind) {
      fileAgentBindings.set(agent, {
        id,
        hash,
        definition,
        resolvedModel: `${descriptor.provider}/${descriptor.model}`,
        ...(documents.length === 0 ? {} : { referenceDocuments: documents }),
        ...(guardrails === undefined || guardrails.length === 0
          ? {}
          : { guardrailDefinitions: guardrails }),
        ...(revision === undefined ? {} : { definitionRevision: revision }),
      });
    }
    return agent;
  }

  /**
   * `problem` with each issue naming the field at fault, as a person editing a definition needs:
   * an unknown tool by its place in `tools` (`tools.1`), and an unknown model as `model`. A file's
   * problem names `tools` as a whole, because a file has no list to point into.
   */
  function fieldNamed(
    problem: AgentFileProblem,
    definition: AgentFileDefinition,
  ): AgentFileProblem {
    const named = (issues: readonly AgentFileIssue[]): AgentFileProblem => ({
      ...problem,
      message: `The definition cannot be used: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
      issues,
    });
    if (problem.code === 'unknown-model' && problem.issues === undefined) {
      return named([{ path: 'model', message: problem.message }]);
    }
    if (problem.code === 'unknown-tool') {
      return named(
        definition.tools.flatMap((name, index) =>
          missingTools([name]).length === 0
            ? []
            : [
                {
                  path: `tools.${index}`,
                  message: `"${name}" is not a registered tool`,
                  reference: name,
                },
              ],
        ),
      );
    }
    return problem;
  }

  /**
   * The problem a model that is in the catalog but cannot be set up leaves a file with. It says why
   * in the words of a {@link ModelSetupError}. Any other error goes to the host's log alone: pages
   * show the problem, and its text can name a key or a path.
   */
  function modelSetupProblem(definition: AgentFileDefinition, error: unknown): AgentFileProblem {
    const message = `The model "${definition.model}" could not be set up`;
    if (error instanceof ModelSetupError) {
      return { code: 'unknown-model', message: `${message}: ${error.message}` };
    }
    options.diagnose(`${message}.`, error);
    return { code: 'unknown-model', message: `${message}.` };
  }

  function evaluate(
    id: string,
    bytes: Uint8Array,
    hash: string,
    revision: number,
    plugin: string | undefined,
  ): FileEntry {
    const invalid = (problem: AgentFileProblem): FileEntry => ({
      id,
      hash,
      revision,
      problem,
    });
    const identifierProblem = checkAgentIdentifier(id, plugin);
    if (identifierProblem !== undefined) return invalid(identifierProblem);
    const text = decodeAgentFile(bytes);
    if (text === undefined) {
      return invalid({ code: 'not-utf8', message: 'The file is not valid UTF-8.' });
    }
    const parsed = parseAgentFile(id, text);
    if (!parsed.ok) return invalid(parsed.problem);
    const { definition } = parsed.file;
    // COR-2120 — the owner guardrails the file names are read once, so what is checked, what the
    // agent is built from and what its identity folds in are one reading of the files.
    const guardrails = ownerCopiesNamedBy(definition, ownerGuardrailsNow());
    const checked = checkDeployment(id, definition, false, guardrails);
    if ('problem' in checked) return { id, hash, revision, definition, problem: checked.problem };
    // The documents are read when the scan settles, which is async: the entry waits for them.
    if (definition.references !== undefined) {
      return { id, hash, revision, definition, descriptor: checked.descriptor, guardrails };
    }
    try {
      // Built at the last revision this catalog knows; a changed file is rebuilt at its new one
      // when the scan settles (`settle`), before anything reads it.
      const definitionRevision = recorded.get(id)?.revision ?? 1;
      const identity = guardrailIdentity(hash, guardrails);
      const agent = buildAgent(
        id,
        identity,
        definition,
        checked.descriptor,
        definitionRevision,
        [],
        true,
        guardrails,
      );
      return {
        id,
        hash,
        revision,
        definition,
        descriptor: checked.descriptor,
        agent,
        definitionRevision,
        ...(guardrails.length === 0 ? {} : { identity, guardrails }),
      };
    } catch (error) {
      return { id, hash, revision, definition, problem: modelSetupProblem(definition, error) };
    }
  }

  const tooLarge = (id: string, size: number, revision: number): FileEntry => ({
    id,
    hash: undefined,
    revision,
    problem: {
      code: 'file-too-large',
      message: `The file is ${size} bytes; an agent file may be at most ${AGENT_FILE_SIZE_LIMIT}.`,
    },
  });
  const unreadable = (id: string, error: unknown, revision: number): FileEntry => ({
    id,
    hash: undefined,
    revision,
    problem: {
      code: 'unreadable',
      message: `The file could not be read: ${error instanceof Error ? error.message : String(error)}`,
    },
  });

  /**
   * The revision of the file `id` at `hash`, read from the record on every scan: the record is the
   * authority, and another process on the same store may have raised it while this catalog was not
   * looking (a peer's edit and revert between two scans leaves this catalog's last-seen hash equal
   * to the file's while the record is two revisions on). Reading writes nothing when the record
   * already describes `hash`.
   *
   * A catalog adopts the record freely but writes a new revision only from a reading it can trust
   * is current. A scan reads the file, and settles it against the store later; a peer may edit and
   * record the new content in between. If the record describes other content while `hash` is what
   * this catalog itself last recorded, the scan may be that stale reading, and writing would record
   * a revert that never happened. The write is deferred once for each record hash: the revision is
   * kept for this scan, and the next scan decides (a stale reading does not repeat, and a genuine
   * revert is written then). A catalog that has recorded nothing yet (its first scan after a start)
   * has no last-recorded hash and never defers: it writes, so the revision it lists always names
   * the content it lists it with, as after a restart that follows an offline edit. The price is a
   * narrow race on that first scan, where a stale first read can over-count a peer's edit, and
   * never lowers a revision. A record that cannot be read or written leaves the last known
   * revision, or 1, and the next scan tries again; the failure is reported when it is new (the
   * first after a success, or at a different hash), not on every scan that finds the store still
   * down.
   */
  async function revisionOf(id: string, entry: FileEntry): Promise<number> {
    const { definition } = entry;
    // The record describes the identity hash; a writer declares the file's own bytes (`savers`).
    const fileHash = entry.hash ?? '';
    const hash = entry.identity ?? fileHash;
    if (definition === undefined) return recorded.get(id)?.revision ?? 1;
    const known = recorded.get(id);
    try {
      const record = await revisions.advance(id, hash, {
        version: versionOf(id, fileHash, definition, entry.documents),
        // Only a catalog whose own last-recorded hash is the file's can tell a stale reading from
        // a change: a reading that matches what it last recorded is the one a peer may have
        // overtaken. Once per record hash.
        defer: (current) =>
          known?.hash === hash && deferredAgainst.get(id)?.has(current.hash) !== true,
      });
      failedAt.delete(id);
      if (record.hash !== hash) {
        const against = deferredAgainst.get(id) ?? new Set<string>();
        against.add(record.hash);
        deferredAgainst.set(id, against);
        return known?.revision ?? record.revision;
      }
      deferredAgainst.delete(id);
      recorded.set(id, record);
      return record.revision;
    } catch (error) {
      const kept = known?.revision ?? 1;
      if (failedAt.get(id) !== hash) {
        failedAt.set(id, hash);
        options.diagnose(
          `The revision of agent file "${id}" could not be recorded, so it stays at ${kept}.`,
          error,
        );
      }
      return kept;
    }
  }

  /**
   * The version to record if the revision is raised for `hash`: the definition, when, and by whom.
   * A hash no writer declared is an edit made outside it, and has no saver.
   */
  function versionOf(
    id: string,
    hash: string,
    definition: AgentFileDefinition,
    documents: readonly AgentReferenceDocument[] | undefined,
  ): AgentVersionInput {
    const { retainedRevisions } = options;
    const saver = savers.get(`${id}:${hash}`);
    return {
      definition,
      ...(documents === undefined || documents.length === 0
        ? {}
        : { referenceDigests: digestsOf(documents) }),
      savedAt: options.runtime.clock.nowISO(),
      savedBy: saver?.savedBy ?? null,
      textUnread: saver?.textUnread,
      owner,
      retainedRevisions: async () => {
        const kept = new Set((await retainedRevisions?.(id)) ?? []);
        // What a later change of the text is compared with (COR-3736).
        if (options.workerFileAgents?.onlyOwnersWords() !== true) return kept;
        const saved = await versionStore.list(id);
        const last = await lastSavedByPerson(id, saved);
        if (last !== undefined) kept.add(last.revision);
        return kept;
      },
    };
  }

  /** The entry for a ready file, rebuilt at `revision`. */
  function atRevision(entry: FileEntry, revision: number): FileEntry {
    const { id, hash, definition, descriptor } = entry;
    if (hash === undefined || definition === undefined || descriptor === undefined) return entry;
    try {
      return {
        ...entry,
        agent: buildAgent(
          id,
          entry.identity ?? hash,
          definition,
          descriptor,
          revision,
          entry.documents,
          true,
          entry.guardrails,
        ),
        definitionRevision: revision,
      };
    } catch (error) {
      const { revision: catalogRevision } = entry;
      return {
        id,
        hash,
        revision: catalogRevision,
        definition,
        problem: modelSetupProblem(definition, error),
      };
    }
  }

  /**
   * `entry`, a file with references, with the documents read now: the entry itself when they are
   * what it was built with, otherwise an entry that is `invalid` (a document is missing, unreadable
   * or too large) or ready, with its agent built at the last revision this catalog knows. The
   * revision is settled afterwards, by {@link settleRevisions}.
   */
  async function withReferences(entry: FileEntry): Promise<FileEntry> {
    const { id, hash, revision, definition, descriptor } = entry;
    if (hash === undefined || definition?.references === undefined || descriptor === undefined) {
      return entry;
    }
    const loaded = await loadReferenceDocuments(
      options.source,
      definition.references,
      referenceCache,
      id,
    );
    if (!loaded.ok) return { id, hash, revision, definition, descriptor, problem: loaded.problem };
    const guardrails = entry.guardrails ?? [];
    const identity = guardrailIdentity(referenceIdentity(hash, loaded.documents), guardrails);
    if (entry.agent !== undefined && entry.identity === identity) return entry;
    const definitionRevision = recorded.get(id)?.revision ?? 1;
    try {
      return {
        id,
        hash,
        revision,
        definition,
        descriptor,
        identity,
        documents: loaded.documents,
        guardrails,
        agent: buildAgent(
          id,
          identity,
          definition,
          descriptor,
          definitionRevision,
          loaded.documents,
          true,
          guardrails,
        ),
        definitionRevision,
      };
    } catch (error) {
      return { id, hash, revision, definition, problem: modelSetupProblem(definition, error) };
    }
  }

  /** Whether reading the references again found something `before` does not describe. */
  function referencesMoved(before: FileEntry, after: FileEntry): boolean {
    return (
      before.identity !== after.identity ||
      before.problem?.code !== after.problem?.code ||
      before.problem?.message !== after.problem?.message
    );
  }

  /** What the scan before the last one held, which a change is told against (COR-3670). */
  let entriesBefore: ReadonlyMap<string, FileEntry> = new Map();

  /** Settles the revision of every ready file in a scan (see the module documentation). */
  async function settleRevisions(
    entries: ReadonlyMap<string, FileEntry>,
    before: ReadonlyMap<string, FileEntry>,
  ): Promise<ReadonlyMap<string, FileEntry>> {
    entriesBefore = before;
    // An entry kept from the last scan is judged again from what it was before it was judged.
    const loaded = new Map([...entries].map(([id, entry]) => [id, entry.judged ?? entry]));
    const settled = new Map(loaded);
    const referenced = new Set<string>();
    for (const [id, scanned] of loaded) {
      for (const path of scanned.definition?.references ?? []) {
        referenced.add(referenceCacheKey(id, path));
      }
      let entry = scanned;
      if (hasReferences(entry)) {
        entry = await withReferences(entry);
        settled.set(id, entry);
      }
      if (entry.problem !== undefined || entry.hash === undefined) continue;
      if (entry.definition === undefined) continue; // A ready entry always has one.
      const revision = await revisionOf(id, entry);
      if (revision !== entry.definitionRevision) settled.set(id, atRevision(entry, revision));
    }
    // Only once every revision is settled: what a Worker can do now is no part of an agent's content.
    for (const [id, entry] of settled) settled.set(id, await withStanding(entry));
    // A document no agent names any more is not kept.
    for (const key of referenceCache.keys()) if (!referenced.has(key)) referenceCache.delete(key);
    // Child references are resolved only after every file has been loaded, so deleting or restoring
    // a referenced file updates the referrer's state in the same catalog rebuild. A round reads what
    // the one before it found, so an agent waits however far below it the cause is.
    for (let found = true; found;) {
      found = false;
      const last = new Map(settled);
      for (const [id, entry] of last) {
        if (isChildAgentsProblem(entry.problem)) continue;
        const next = await withHelpers(entry, last);
        if (next === entry) continue;
        settled.set(id, next);
        found = true;
      }
    }
    // One that names two helpers names each that waits, whichever round found it.
    const waiting = new Map(settled);
    for (const [id, entry] of waiting) {
      if (isChildAgentsProblem(entry.problem)) settled.set(id, await withHelpers(entry, waiting));
    }
    // The intent is read in the same asynchronous settle pass as revisions.
    // A second Bureau therefore sees the reservation before this scan publishes
    // an object which a source write made visible between the two processes.
    const aliases = new Map<string, string>();
    const hidden = new Set<string>();
    if (options.renameStore !== undefined) {
      const intents = new Map<string, AgentIdRenameRecord>();
      for (const id of settled.keys()) {
        const intent = await options.renameStore.get(id);
        if (intent !== undefined) intents.set(intent.from, intent);
      }
      for (const intent of intents.values()) {
        // Only cutover moves the visible identity. Earlier phases preserve the
        // source while a target file may already exist.
        if (intent.phase !== 'cutover') {
          aliases.set(intent.to, intent.from);
          hidden.add(intent.to);
        } else {
          aliases.set(intent.from, intent.to);
          hidden.add(intent.from);
        }
      }
    }
    for (const id of hidden) settled.delete(id);
    // Publish the resolution table and the exact entry generation it applies
    // to together. A caller never combines a just-cut-over alias with the
    // previous generation of entries (or vice versa).
    publishedRenameView = { entries: settled, aliases };
    return settled;
  }

  /**
   * `entry` as the agents it hands work to leave it, among `entries`: one that can't use them loses
   * its agent and keeps the rest, as a file whose Worker can't be used does.
   */
  async function withHelpers(
    entry: FileEntry,
    entries: ReadonlyMap<string, FileEntry>,
  ): Promise<FileEntry> {
    if (entry.definition?.children === undefined) return entry;
    const problem =
      childAgentsProblem(
        entry.id,
        entry.definition,
        entries.values(),
        (name) => entries.get(name)?.problem,
      ) ?? (await unsavedOverHelpers(entry, entries));
    if (problem === undefined) return entry;
    const { agent: _agent, ...rest } = entry;
    return { ...rest, judged: entry.judged ?? entry, problem };
  }

  /**
   * COR-3670 — what `entry` waits for when the Worker of an agent below it may not run its words: a
   * helper is given what this agent says, so whoever paired that Worker has to have saved this file
   * too. Without it every hand-over would be refused, and nothing would say so.
   */
  async function unsavedOverHelpers(
    entry: FileEntry,
    entries: ReadonlyMap<string, FileEntry>,
  ): Promise<AgentFileProblem | undefined> {
    if (entry.problem !== undefined && !isChildAgentsProblem(entry.problem)) return undefined;
    const reached = (entry.definition?.children ?? []).map((name, index) => ({
      name,
      index,
      choices: workersUnder(entries.get(name), entries),
    }));
    if (reached.every(({ choices }) => choices.length === 0)) return undefined;
    const author = await authorOf(entry);
    const waits = reached.filter(({ choices }) =>
      choices.some((choice) => options.workerFileAgents?.runsWordsOf(choice, author) === false),
    );
    return waits.length === 0 ? undefined : workerHelpersProblem(waits);
  }

  /** COR-3670 — every Worker that `entry`, or an agent below it, is on. */
  function workersUnder(
    entry: FileEntry | undefined,
    entries: ReadonlyMap<string, FileEntry> = directoryWatcher.entries(),
  ): readonly AgentWorkerChoice[] {
    const asked = new Set<FileEntry>();
    const look = (one: FileEntry | undefined): readonly AgentWorkerChoice[] => {
      if (one?.definition === undefined || asked.has(one)) return [];
      asked.add(one);
      const choice = workerChoiceOf(one.definition);
      if (choice !== undefined) return [choice];
      return (one.definition.children ?? []).flatMap((child) => look(entries.get(child)));
    };
    return look(entry);
  }

  function isChildAgentsProblem(problem: AgentFileProblem | undefined): boolean {
    return problem?.issues?.some((issue) => issue.path.startsWith('children.')) === true;
  }

  const directoryWatcher = createDefinitionScanner<FileEntry>({
    source: options.source,
    label: 'agent directory',
    runtime: options.runtime,
    diagnose: options.diagnose,
    revision: deploymentRevision,
    evaluate,
    tooLarge,
    unreadable,
    sameSignature,
    isRejected: (entry) => entry.problem !== undefined,
    settle: settleRevisions,
    afterScan: () => scheduleReferencePoll(),
  });
  const { refresh } = directoryWatcher;

  let closing = false;
  let referenceTimer: unknown;
  /** The poll that is reading references now, so `close()` can wait for it. */
  let polling: Promise<void> | undefined;

  /**
   * Arms the next read of the references while any agent has some. A source reports changes to
   * agent files, not to the documents they name, so nothing else would notice an edit to one.
   */
  function scheduleReferencePoll(): void {
    if (closing || referenceTimer !== undefined) return;
    const period = options.source.referencePollMilliseconds;
    if (period === undefined) return;
    if (![...directoryWatcher.entries().values()].some(hasReferences)) return;
    referenceTimer = options.runtime.timers.setTimeout(() => {
      referenceTimer = undefined;
      polling = pollReferences().finally(() => {
        polling = undefined;
      });
    }, period);
  }

  /** `entry` with everything but its own file read again: its documents, its Worker, its helpers. */
  const readAgain = async (entry: FileEntry): Promise<FileEntry> =>
    withHelpers(
      await withStanding(await withReferences(entry.judged ?? entry)),
      directoryWatcher.entries(),
    );

  /** Read every agent's references; rescan if one moved. Never rejects. */
  async function pollReferences(): Promise<void> {
    try {
      for (const entry of directoryWatcher.entries().values()) {
        if (closing || !hasReferences(entry)) continue;
        if (referencesMoved(entry, await readAgain(entry))) {
          await refresh();
          return;
        }
      }
    } catch (error) {
      options.diagnose('The reference documents of the agent files could not be read.', error);
    } finally {
      scheduleReferencePoll();
    }
  }

  /** The definition as the source holds it now, read from the source and not from the last scan. */
  async function readFresh(id: string): Promise<DefinitionEntry | undefined> {
    const entries = await options.source.load();
    return entries.find((candidate) => candidate.id === id);
  }

  const editors =
    options.definitionEditors ??
    createDefinitionEditorStore(textValueStore(new MemoryStorage()), options.diagnose);
  /** The editors of files that went, dropped before any later write records one. */
  let forgetting: Promise<void> = Promise.resolve();

  /**
   * COR-3421 — records who saved the revision the catalog now has for the file at `hash`, having read
   * the documents `read`; nobody when `read` is undefined.
   */
  async function recordEditor(
    id: string,
    hash: string,
    editor: StoredDefinitionEditor | undefined,
    read: readonly AgentReferenceDigest[] | undefined,
    onlyRevision?: number,
  ): Promise<void> {
    await forgetting;
    try {
      const entry = directoryWatcher.entries().get(id);
      const record = await revisions.read(id);
      // A file another hand changed since, or whose revision was not recorded, is nobody's.
      if (entry?.hash !== hash || record?.hash !== (entry.identity ?? entry.hash)) return;
      // Nor is one whose documents another hand changed since the save read them (COR-3670).
      if (read !== undefined && !sameDigests(read, entry.documents)) return;
      if (onlyRevision !== undefined && record.revision !== onlyRevision) return;
      const key = definitionEditorKey('agent', id, record.revision);
      await editors.record(key, record.hash, read === undefined ? undefined : editor);
      // COR-3670 — who saved it decides whether its Worker runs it, so it is judged again.
      if (workersUnder(entry).length > 0) await refresh();
    } catch (error) {
      options.diagnose(`Could not record who saved agent file "${id}".`, error);
    }
  }

  /** COR-3670 — see {@link AgentFileCatalog.documentsSavedBy}. */
  async function documentsSavedBy(
    id: string,
    editor: StoredDefinitionEditor | undefined,
    hash: string,
  ): Promise<readonly AgentReferenceDigest[] | undefined> {
    // The scan settles an edit made by hand as a revision of its own, which nobody saved.
    await refresh();
    const entry = directoryWatcher.entries().get(id);
    const record = await revisions.read(id);
    if (entry === undefined || record === undefined) return undefined;
    if (record.hash !== (entry.identity ?? entry.hash)) return undefined;
    const documents = digestsOf(entry.documents ?? []);
    if (options.workerFileAgents?.onlyOwnersWords() !== true) return documents;
    if (entry.hash !== hash) return undefined;
    const last = await editors.read(definitionEditorKey('agent', id, record.revision), record.hash);
    return last !== undefined && definitionDigest(last) === definitionDigest(editor)
      ? documents
      : undefined;
  }

  /**
   * COR-3670 — the documents of `entry` as `reader` reads them before they save it, each marked when
   * it isn't as they last saved the agent with it. This is the one place that says so. It asks nothing
   * about where the agent runs: whoever saves it answers for its documents from then on, and a later
   * change of its model, or of a helper's, can take them to a Worker. Where a Worker runs anybody's
   * words nobody answers for any, and none is marked.
   */
  async function referenceStatesOf(
    entry: FileEntry,
    reader: string | undefined,
  ): Promise<readonly AgentReferenceState[]> {
    const documents = entry.documents ?? [];
    const only = options.workerFileAgents?.onlyOwnersWords() === true;
    const saved = new Map<string, string>();
    if (only && documents.length > 0 && reader !== undefined) {
      for (const version of await versionStore.list(entry.id)) {
        const editor = await editors.read(definitionEditorKey('agent', entry.id, version.revision));
        if (editor?.by !== 'person' || editor.principal !== reader) continue;
        for (const { path, digest } of version.referenceDigests ?? []) saved.set(path, digest);
        break;
      }
    }
    return documents.map((document) => ({
      ...document,
      changed: only && saved.get(document.path) !== document.digest,
    }));
  }

  /** COR-3736 — the newest of `versions`, which are newest first, that a person saved. */
  async function lastSavedByPerson(
    id: string,
    versions: readonly AgentVersionRecord[],
  ): Promise<AgentVersionRecord | undefined> {
    for (const version of versions) {
      const key = definitionEditorKey('agent', id, version.revision);
      const editor = await editors.read(key, version.hash);
      if (editor?.by === 'person') return version;
    }
    return undefined;
  }

  /**
   * COR-3736 — whether the text of `versions[index]` was saved here: by a save whose author is
   * recorded, or by one that says its text was read. `versions` are newest first. A version
   * made because a document or a guardrail changed holds the text of the one before it.
   */
  async function textSavedHere(
    id: string,
    versions: readonly AgentVersionRecord[],
    index: number,
  ): Promise<boolean> {
    const definition = versions[index]?.definition;
    if (definition === undefined) return false;
    for (const version of versions.slice(index)) {
      if (changedDefinitionKeys(version.definition, definition).length > 0) return false;
      if (version.savedBy !== null && version.textUnread === false) return true;
      const key = definitionEditorKey('agent', id, version.revision);
      if ((await editors.read(key, version.hash)) !== undefined) return true;
    }
    return false;
  }

  /**
   * COR-3736 — how the text of `entry`, whose file reads `text`, differs from what a person last saved
   * here, or `undefined` when no hand changed it since. Like {@link referenceStatesOf} it asks nothing
   * about where the agent runs. A history that can't be read vouches for no text.
   */
  async function textChangeOf(
    entry: FileEntry,
    text: string | undefined,
  ): Promise<AgentTextChange | undefined> {
    const { id, definition } = entry;
    if (options.workerFileAgents?.onlyOwnersWords() !== true) return undefined;
    if (definition === undefined || isNamespacedIdentifier(id)) return undefined;
    const whole = { text: text ?? '', lastSaved: null };
    try {
      const saved = await versionStore.list(id);
      const [newest] = saved;
      const settled =
        newest !== undefined && changedDefinitionKeys(newest.definition, definition).length === 0;
      if (settled && (await textSavedHere(id, saved, 0))) return undefined;
      const last = await lastSavedByPerson(id, saved);
      if (last === undefined) return whole;
      const changed = changedDefinitionKeys(last.definition, definition);
      if (changed.length === 0) return undefined;
      const { revision, savedAt } = last;
      // `examples` are the file's own: no operation writes them, so none can be compared.
      if (changed.includes('examples')) {
        return { ...whole, lastSaved: { revision, savedAt, text: null } };
      }
      return {
        text: textOfDefinition(definition),
        lastSaved: { revision, savedAt, text: textOfDefinition(last.definition) },
      };
    } catch (error) {
      if (!closing) options.diagnose(`Could not read who saved the text of "${id}".`, error);
    }
    return whole;
  }

  /** COR-3736 — see `textRead` of the writer. */
  async function textRead(
    id: string,
    hash: string,
    shownHash: string | undefined,
  ): Promise<boolean> {
    if (options.workerFileAgents?.onlyOwnersWords() !== true || shownHash === hash) return true;
    await refresh();
    const entry = directoryWatcher.entries().get(id);
    return entry?.hash === hash && (await textChangeOf(entry, undefined)) === undefined;
  }

  /**
   * COR-3670 — whether a save of `id` that changes nothing names whoever made it. Over a Worker it
   * does for the person who paired it, as saving is what lets the file run. For any other agent it
   * does only while nobody is recorded for the file and its documents as they are.
   */
  async function unchangedSaveNames(id: string, hides: HiddenModel | undefined): Promise<boolean> {
    await refresh();
    const entry = directoryWatcher.entries().get(id);
    if (entry === undefined) return false;
    const choices = workersUnder(entry);
    if (choices.length > 0) return !choices.some((choice) => hides?.(workerRowOf(choice)) === true);
    if (options.workerFileAgents?.onlyOwnersWords() !== true) return false;
    const record = await revisions.read(id);
    if (record === undefined) return false;
    const editor = await editors.read(
      definitionEditorKey('agent', id, record.revision),
      record.hash,
    );
    return editor === undefined;
  }

  /** Removes the editor of `id`'s current revision, and answers how to put it back. */
  async function forgetEditor(id: string): Promise<() => Promise<void>> {
    const record = await revisions.read(id);
    if (record === undefined) return async () => {};
    const key = definitionEditorKey('agent', id, record.revision);
    const editor = await editors.read(key, record.hash);
    await editors.forget(key);
    return () => editors.record(key, record.hash, editor);
  }

  async function forgetRemoved(earlier: Promise<void>, id: string): Promise<void> {
    await earlier;
    try {
      if ((await readFresh(id)) === undefined) await forgetEditor(id);
    } catch (error) {
      options.diagnose(`Could not forget who saved agent file "${id}".`, error);
    }
  }

  // A file removed by hand passes no writer.
  directoryWatcher.onChange((change) => {
    for (const id of change.removed) {
      forgetting = forgetRemoved(forgetting, id);
    }
  });

  const writer = createAgentFileWriter({
    source: options.source,
    read: readFresh,
    async assertWriteAllowed(id) {
      const intent = await options.renameStore?.get(id);
      if (intent === undefined) return;
      throw new AgentFileError(
        'agent-file-renaming',
        `Agent file "${id}" is changing identifier to "${intent.to}". Wait for that change to finish.`,
      );
    },
    async admitSourceWrite(id) {
      const store = options.renameStore;
      if (store === undefined) return async () => undefined;
      const write = {
        agentName: id,
        scheduleId: options.runtime.identifiers.next('agent-file-write'),
      };
      try {
        await store.beginSourceWrite(write);
      } catch {
        throw new AgentFileError(
          'agent-file-renaming',
          `Agent file "${id}" is changing identifier. Wait for that change to finish.`,
        );
      }
      return async () => {
        await store.finishSourceWrite(write);
      };
    },
    recordEditor: (id, hash, savedBy, read) => recordEditor(id, hash, editorOfActor(savedBy), read),
    documentsSavedBy: (id, savedBy, hash) => documentsSavedBy(id, editorOfActor(savedBy), hash),
    textRead,
    async copyRead(from, savedBy, readHash) {
      const only = options.workerFileAgents?.onlyOwnersWords() === true;
      const shipped = from !== undefined && isNamespacedIdentifier(from);
      if (!only || shipped) return { read: true, named: true };
      await refresh();
      const hash = from === undefined ? undefined : directoryWatcher.entries().get(from)?.hash;
      if (readHash !== undefined && readHash !== hash) return { read: false, named: false };
      if (from === undefined || hash === undefined) return { read: true, named: true };
      return {
        read: await textRead(from, hash, undefined),
        named: (await documentsSavedBy(from, editorOfActor(savedBy), hash)) !== undefined,
      };
    },
    unchangedSaveNames,
    forgetEditor,
    async reclaimRetirementMarker(id) {
      const source = await readFresh(id);
      if (source === undefined || source.problem !== undefined) return undefined;
      const text = decodeAgentFile(source.bytes);
      const intent = text === undefined ? undefined : agentIdRenameRetirementIntent(text);
      if (intent === undefined || intent.from !== id) return undefined;
      const completed = await options.renameStore?.completed(intent.from, intent.to);
      return completed?.sourceHash === intent.sourceHash ? source.hash : undefined;
    },
    codexBilling(definition) {
      const resolved = resolveCodex(definition);
      return 'code' in resolved ? undefined : resolved.billing;
    },
    defaultApprovals: async () =>
      defaultLevels(options.tools, await options.savedToolApprovals?.()),
    async lastSaved(id) {
      const [latest] = await versionStore.list(id);
      return latest?.definition;
    },
    async validate(id, definition, before, referenceDefinitionId, kept, workerWrite) {
      refuseWorkerWrite(definition, workerWrite);
      if (workerWrite.byKey === true) {
        await assertWorkingFolderForKey(definition, options.overlapsOwnFolder);
      }
      const onWorker = isWorkerModel(definition.model);
      // A file may name the tools of a disabled plugin (COR-2236): it is written, and listed
      // `needs-setup` until the plugin is enabled. So is one that keeps a payer Codex does not use
      // now (COR-3265).
      const checked = checkDeployment(id, definition, true, undefined, kept);
      if ('problem' in checked) return checked.problem;
      const refused = checkSkillGrants(definition, before);
      if (refused !== undefined) return refused;
      const forbidden = checkModelPolicy(
        definition,
        definition.codex === undefined && !onWorker ? undefined : checked.descriptor,
      );
      if (forbidden !== undefined) return forbidden;
      const unsupported = checkDefaultEffort(definition);
      if (unsupported !== undefined) return unsupported;
      // The host's resolver is asked here too, so a write is refused for a model it cannot set
      // up rather than committed and then listed invalid.
      try {
        if (definition.codex === undefined && !onWorker) {
          options.resolveGenerate(checked.descriptor);
        }
      } catch (error) {
        return modelSetupProblem(definition, error);
      }
      // A reference the source cannot read would list the file `invalid` as soon as it was written.
      if (definition.references !== undefined) {
        const loaded = await loadReferenceDocuments(
          options.source,
          definition.references,
          undefined,
          referenceDefinitionId ?? id,
        );
        if (!loaded.ok) return loaded.problem;
      }
      return undefined;
    },
    refresh: directoryWatcher.reload,
    expectSave(id, hash, savedBy, textUnread) {
      const key = `${id}:${hash}`;
      savers.set(key, { savedBy: ownerOrLocal(savedBy), textUnread });
      return () => {
        savers.delete(key);
      };
    },
  });

  const versions: AgentFileVersions = {
    list: (id) => versionStore.list(id),

    async restore(id, revision, restoreOptions) {
      // Read before the first await: the caller owns `restoreOptions`.
      const { expectedHash, savedBy, approvalChanges, hides, expectedReferences, shownHash } =
        restoreOptions;
      const saved = await versionStore.list(id);
      const index = saved.findIndex((candidate) => candidate.revision === revision);
      const version = saved[index];
      if (version === undefined) throw unknownAgentVersion(id, revision);
      const only = options.workerFileAgents?.onlyOwnersWords() === true;
      return writer.update(id, agentFileInputOf(version.definition), {
        expectedHash,
        savedBy,
        approvalChanges,
        hides,
        expectedReferences,
        acceptsUnreadReferences: true,
        shownHash,
        // The page of the file as it is shows nothing of an earlier version.
        textUnread: only && !(await textSavedHere(id, saved, index)),
      });
    },
  };

  return {
    ...writer,
    versions,

    async editorOf(id, revision, hash) {
      // A plugin's read-only file is the deployment's: it registered it, and nothing writes it.
      const listed = directoryWatcher.entries().get(id);
      if (listed !== undefined && pluginOfListing(id, listed.problem) !== undefined) {
        return DEPLOYMENT_EDITOR;
      }
      if (revision !== undefined) {
        const pinned = await editors.read(definitionEditorKey('agent', id, revision), hash);
        return pinned ?? UNKNOWN_EDITOR;
      }
      // Settles a file or a reference document changed since the last scan.
      await this.detail(id);
      const entry = directoryWatcher.entries().get(id);
      const record = await revisions.read(id);
      if (entry?.hash === undefined || record?.hash !== (entry.identity ?? entry.hash)) {
        return UNKNOWN_EDITOR;
      }
      const key = definitionEditorKey('agent', id, record.revision);
      return (await editors.read(key, record.hash)) ?? UNKNOWN_EDITOR;
    },

    documentsSavedBy,

    async renameWarning(id) {
      await refresh();
      const entry = directoryWatcher.entries().get(id);
      return warningOf(entry !== undefined && (await textChangeOf(entry, undefined)) !== undefined);
    },

    async recordRenamer(id, hash, renamerOf) {
      // The last scan may still hide the new identifier, from before the cutover.
      await refresh();
      const read = digestsOf(directoryWatcher.entries().get(id)?.documents ?? []);
      const renamer = await renamerOf(read);
      // No renamer is not a writer who is nobody: a call that completed the same change first
      // removed it after recording it. The identifier was never used before, so it has no other
      // editor to clear.
      if (renamer === undefined) return;
      // The publication is the identifier's first revision. A later one is another write's, even
      // with the same content, and a late call must not take it.
      await recordEditor(id, hash, renamer, read, 1);
    },

    async publishRenameTarget(from, to, renameOptions) {
      // A deleted target can still own retained versions and pinned runs. It
      // is not an absent identity, so never reuse its revision namespace.
      const historical = await revisions.read(to);
      const intent = await options.renameStore?.get(from);
      const target = await readFresh(to);
      const ownPublishedTarget =
        intent !== undefined &&
        intent.from === from &&
        intent.to === to &&
        intent.sourceHash === renameOptions.expectedHash &&
        target?.hash === (intent.target?.hash ?? renameOptions.expectedHash);
      // Recovery may arrive after our conditional target write committed and
      // its scan advanced this target's revision, but before the executor
      // persisted its next receipt. Only the exact durable intent plus exact
      // target bytes proves that this is our own publication.
      if (ownPublishedTarget) {
        return { id: to, hash: intent.target?.hash ?? renameOptions.expectedHash };
      }
      if (historical !== undefined) {
        throw new AgentFileError(
          'agent-file-exists',
          `The identifier "${to}" was used before and cannot be reused by an identifier change.`,
        );
      }
      const textUnread = !(await textRead(from, renameOptions.expectedHash, undefined));
      return writer.publishRenameTarget(from, to, { ...renameOptions, textUnread });
    },

    problemsSeenBy,
    workerProblemOf,
    workerChoiceOf(id) {
      const definition = publishedRenameView.entries.get(id)?.definition;
      return definition && workerChoiceOf(definition);
    },

    list() {
      return [...publishedRenameView.entries.values()]
        .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .map(toListing);
    },

    async detail(id, reader) {
      // A file edited since the last scan is settled first, so the text, the hash, and the
      // revision it returns describe one content: serving the new text at the previous scan's
      // revision would pair a revision with content it does not name. A file that keeps changing
      // under the reads is served as evaluated now, as an unsettled read.
      for (let attempt = 0; ; attempt += 1) {
        const known = publishedRenameView.entries.get(id);
        if (known === undefined) return undefined;
        const raw = await readFresh(id);
        if (raw === undefined) return undefined;
        const revision = deploymentRevision();
        let entry: FileEntry;
        let text: string | undefined;
        if (raw.problem !== undefined) {
          entry =
            raw.problem.code === 'file-too-large'
              ? tooLarge(id, raw.problem.size ?? 0, revision)
              : unreadable(id, new Error(raw.problem.message), revision);
        } else {
          // The documents an agent names are read again too: they can have changed since the scan. So
          // can what its Worker may run, when another process saved the file.
          const stale =
            known.hash !== raw.hash ||
            ((hasReferences(known) || workersUnder(known).length > 0) &&
              referencesMoved(known, await readAgain(known)));
          if (stale && attempt < DETAIL_SETTLE_ATTEMPTS) {
            await refresh();
            continue;
          }
          try {
            entry =
              known.hash === raw.hash && known.revision === revision
                ? known
                : evaluate(id, raw.bytes, raw.hash, revision, raw.plugin);
            // An entry evaluated here has not read its documents yet.
            if (entry.agent === undefined && hasReferences(entry)) {
              entry = await withReferences(entry.judged ?? entry);
            }
            entry = await withHelpers(await withStanding(entry), directoryWatcher.entries());
            text = decodeAgentFile(raw.bytes);
          } catch (error) {
            entry = unreadable(id, error, revision);
          }
        }
        const textChange = await textChangeOf(entry, text);
        return {
          ...toListing(entry),
          ...(textChange === undefined ? {} : { textChange }),
          text: text ?? null,
          definition: entry.definition ?? null,
          ...(entry.documents === undefined
            ? {}
            : {
                referenceSizes: referenceSizesOf(entry.documents),
                referenceDocuments: await referenceStatesOf(entry, reader),
              }),
        };
      }
    },

    tools() {
      const users = new Map<string, string[]>();
      const userApprovals = new Map<string, Record<string, ToolApprovalMode>>();
      for (const entry of publishedRenameView.entries.values()) {
        if (entry.agent === undefined || entry.definition === undefined) continue;
        const stated = entry.definition.approvals;
        for (const name of entry.definition.tools) {
          users.set(name, [...(users.get(name) ?? []), entry.id]);
          const mode =
            stated !== undefined && Object.hasOwn(stated, name) ? stated[name] : undefined;
          if (mode !== undefined) {
            userApprovals.set(name, { ...userApprovals.get(name), [entry.id]: mode });
          }
        }
      }
      return Object.entries(options.tools)
        .map(([name, tool]): AgentToolDescription => ({
          name,
          description: tool.description,
          shortDescription: readToolShortDescription(tool.metadata) ?? null,
          title: readToolTitle(tool.metadata) ?? null,
          ...describeToolCapability(tool),
          ...toolOrigin(name, tool, options),
          users: (users.get(name) ?? []).toSorted(),
          userApprovals: userApprovals.get(name) ?? {},
        }))
        .toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    },

    find(id) {
      return publishedRenameView.entries.get(publishedRenameView.aliases.get(id) ?? id)?.agent;
    },

    ephemeral(id, definition, stricterThan, hides) {
      const refuse = (problem: AgentFileProblem): never => {
        throw new AgentFileError(problem.code, problem.message, problem);
      };
      const bytes = serializeNewAgentFile({ ...definition, a2a: false });
      if (bytes.length > AGENT_FILE_SIZE_LIMIT) {
        return refuse({
          code: 'file-too-large',
          message: `An agent definition may be at most ${AGENT_FILE_SIZE_LIMIT} bytes.`,
        });
      }
      const text = decodeAgentFile(bytes);
      const parsed = text === undefined ? undefined : parseAgentFile(id, text);
      if (parsed === undefined) {
        return refuse({ code: 'not-utf8', message: 'The agent definition is not valid UTF-8.' });
      }
      if (!parsed.ok) return refuse(parsed.problem);
      const { definition: parsedDefinition } = parsed.file;
      if (parsedDefinition.references !== undefined) {
        const message =
          'A definition that is being tried cannot list references: they name documents beside an agent file, and a tried definition has none. Remove references, or save the agent first.';
        return refuse({
          code: 'invalid-frontmatter',
          message,
          issues: [{ path: 'references', message }],
        });
      }
      refuseWorkerWrite(parsedDefinition, { byKey: stricterThan !== undefined, hides });
      const checked = checkDeployment(id, parsedDefinition);
      if ('problem' in checked) return refuse(fieldNamed(checked.problem, parsedDefinition));
      const refused = checkSkillGrants(parsedDefinition, undefined);
      if (refused !== undefined) return refuse(refused);
      const forbidden = checkModelPolicy(
        parsedDefinition,
        parsedDefinition.codex === undefined && !isWorkerModel(parsedDefinition.model)
          ? undefined
          : checked.descriptor,
      );
      if (forbidden !== undefined) return refuse(forbidden);
      const unsupported = checkDefaultEffort(parsedDefinition);
      if (unsupported !== undefined) return refuse(unsupported);
      if (stricterThan !== undefined) {
        assertApprovalChange('stricter', {}, approvalsOfDefinition(parsedDefinition), {
          ...defaultLevels(options.tools, stricterThan.saved),
        });
      }
      try {
        return buildAgent(
          id,
          hashAgentFileBytes(bytes),
          parsedDefinition,
          checked.descriptor,
          1,
          [],
          false,
        );
      } catch (error) {
        return refuse(modelSetupProblem(parsedDefinition, error));
      }
    },

    refresh,

    revalidate() {
      validationEpoch += 1;
      return refresh();
    },

    health: directoryWatcher.health,

    onChange: (listener) =>
      directoryWatcher.onChange((change) => {
        const before = entriesBefore;
        const after = publishedRenameView.entries;
        const onWorker = [...before.values(), ...after.values()].some(isOnWorker);
        listener(
          onWorker
            ? { ...change, seenBy: (hides) => changeSeenBy(hides, before, after, change) }
            : change,
        );
      }),

    agentFromSnapshot(snapshot, revision, resolvedModel) {
      // Not `checkDeployment`: a run resumes as the file it began as even if a code agent has
      // since taken the name. Only what the agent needs to run is checked.
      // A run that pins a model (COR-2152) is rebuilt on it, whatever the authored `model` now
      // names; one written before the pin resolves the authored string against today's catalog.
      // COR-2120: the owner guardrails the run began with are the snapshot's copies, so a guardrail
      // file edited, renamed or deleted since never reaches a resumed run. A snapshot written before
      // the field copied none, which is the empty list and not the owner's files as they are now.
      const guardrails = snapshot.guardrailDefinitions ?? [];
      const checked = checkResources(snapshot.definition, false, resolvedModel, guardrails);
      if ('problem' in checked) {
        throw new AgentSnapshotError(
          'snapshot-unresolvable',
          snapshot.id,
          snapshot.hash,
          `The snapshot of "${snapshot.id}" cannot be rebuilt: ${checked.problem.message}`,
          checked.problem.message,
        );
      }
      return buildAgent(
        snapshot.id,
        snapshot.hash,
        snapshot.definition,
        checked.descriptor,
        revision,
        snapshot.referenceDocuments,
        true,
        guardrails,
      );
    },

    async close() {
      closing = true;
      if (referenceTimer !== undefined) options.runtime.timers.clearTimeout(referenceTimer);
      referenceTimer = undefined;
      await polling;
      await directoryWatcher.close();
    },
  };
}

/** The write input type, re-exported for the catalog's callers. */
export type { AgentFileDefinitionInput, AgentFileWriteResult };
