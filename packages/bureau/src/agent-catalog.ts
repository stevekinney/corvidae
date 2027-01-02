/**
 * The unified typed agent catalog (AB-15, AB-22).
 *
 * `AgentDefinitions` replaces the synchronous builder's registry: a plain
 * literal object passed to `createBureau({ agents })`, fixed for the
 * bureau's lifetime. `BureauAgentCatalog` is the read-only, immutable view
 * `bureau.agents` exposes over it — `get`/`find`/`has`/`names`/`entries`/
 * `query`, and nothing that mutates.
 *
 * With `BureauOptions.agentSource` (COR-1524) the catalog also holds agents loaded from
 * Markdown files, which change at run time. Those are reached by runtime string: `find`, `list`,
 * `revisions`, and the file write API. The `D`-typed accessors stay the code-defined map's.
 */

import type {
  AgentGenerationProfile,
  AgentRun,
  BackendDescriptor,
  RunnableAgent,
} from '@lostgradient/operative';
import {
  hasDefinitionResolver,
  projectDescriptor,
  readGenerationProfile,
} from '@lostgradient/operative';
import type { Tool } from 'armorer';

import { AgentFileError, type AgentFileDefinitionInput, type AgentFileProblem } from './agent-file';
import type { AgentWorkerChoice } from './agent-file-worker';
import type { AgentReferenceDigest } from './agent-reference-documents';
import type { AgentIdRenameRecord } from './agent-id-rename-store';
import { agentSkillNames } from './agent-skills';
import {
  type AgentModels,
  describeAgentModels,
  describeAgentModelsFor,
  type HiddenModel,
  withholdsOwnModel,
} from './agent-models';
import { modelPolicyDenialOf, type BureauModelPolicyOptions } from './model-policy';
import type {
  AgentCatalogChange,
  AgentCodeDefinition,
  AgentFileCatalog,
  AgentFileDetail,
  AgentFileVersions,
  AgentListing,
  AgentToolDescription,
  AgentUnavailability,
} from './agent-file-catalog';
import type {
  AgentFileWriter,
  AgentFileWriteResult,
  AgentReferenceDocument,
} from './agent-file-writer';
import { isOfferedCatalogRow } from './models/create-models';
import type { AgentVersionRecord } from './agent-version-store';
import type { AgentDefinitionPin } from './agent-definition-pin';
import {
  createAgentOverrideStore,
  hashAgentOverrides,
  type AgentOverrides,
  type AgentOverrideStore,
} from './agent-override-store';
import { type CodeAgentOverrides, createCodeAgentOverrides } from './code-agent-overrides';
import {
  type DefinitionEditor,
  type DefinitionEditorStore,
  UNKNOWN_EDITOR,
} from './definition-editor';
import {
  effectiveCodeAgent,
  type EffectiveCodeAgentDeployment,
  rebuildsToolbox,
} from './code-agent-effective';
import {
  type ApprovalChanges,
  assertApprovalChange,
  copiedApprovals,
  declaredDefaultLevel,
  defaultLevels,
  type SavedToolLevels,
  type ToolDeclaration,
  type ToolDefaults,
} from './approval-loosening';
import type { ToolApprovalMode } from './tool-approval';
import type { AgentRevision, AgentSnapshotStore } from './agent-snapshot-store';
import { ownerOrLocal } from './owner-of-record';
import {
  type AgentDisabledStore,
  type AgentDisabledToggle,
  createAgentDisabledStore,
} from './agent-disabled-store';

/**
 * A plain literal map of agent name to `RunnableAgent`. There is no
 * constructor, no `.register()`/`.unregister()` lifecycle, and no event
 * stream for registration changes — the map is fixed at `createBureau(...)`
 * call time. The value bound is a two-member union —
 * `RunnableAgent<never, false> | RunnableAgent<any, true>` — covering the
 * "no output schema" shape and the "has some output schema" shape
 * separately, rather than one instantiation of `RunnableAgent<O, H>`. No
 * single concrete `(O, H)` pair works: `AgentRun<O, H>.unwrap()`'s return
 * type is `[H] extends [true] ? O : string`, and a real `StandaloneAgent`
 * (createAgent's return type, structurally similar to but nominally
 * distinct from `RunnableAgent`) forces that conditional to fully expand
 * during the structural check — `<never, boolean>` fits every no-schema
 * agent but rejects every schema'd one (schema'd `unwrap()` returns the
 * schema type, not `string`); `<any, boolean>`/`<any, any>` do the reverse
 * or fail outright, because a concrete (non-generic-parameter) `H`
 * deterministically picks ONE conditional branch — `boolean` picks false,
 * and `any` picks true (`[any] extends [true]` resolves the true branch
 * here, not a union of both, unlike a bare `Cond<any>` reference checked in
 * isolation). Two exact-shape union members sidestep the conditional
 * entirely: each member matches one shape outright, and `any` in the second
 * member's `O` slot only needs to absorb the OUTPUT type (which `unwrap()`
 * returns) once `H` is already the concrete literal `true` picking that
 * branch. `AgentOutput`/`AgentHasOutput` below infer from each entry's OWN
 * concrete type (`D[TName]`), not from this bound, so lookups through the
 * catalog stay precisely typed regardless of this union's own imprecision.
 */
export type AnyRunnableAgent =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- required for the has-output union member; see comment above.
  RunnableAgent | RunnableAgent<any, true>;

export type AgentDefinitions = Record<string, AnyRunnableAgent>;

/** The literal agent names of `D`, widened to `string` for runtime use. */
export type AgentNames<D extends AgentDefinitions> = keyof D & string;

/**
 * `D[TName]`'s validated output type — `never` when that agent has none.
 *
 * Matches `RunnableAgent<never, false>` and `RunnableAgent<infer O, true>`
 * as two SEPARATE branches, deliberately not one `RunnableAgent<infer O,
 * boolean>` check — the same conditional-expansion problem `AgentDefinitions`'
 * own doc comment describes for the value bound above recurs here for a
 * different reason. `RunnableAgent.run()` returns `AgentRun<O, H>`, and
 * `AgentRun`'s `unwrap()`/`result()` members embed `H`-conditional types
 * (`UnwrappedValue<O, H>`, `RunResult<O, H>`). Checking a real schema'd
 * `StandaloneAgent<O, true>` against a target with `H` fixed to the
 * non-literal `boolean` collapses those conditionals structurally (`[boolean]
 * extends [true]` is false, since `boolean` is not assignable to the literal
 * `true`) before `O` is ever inferred from them — so `infer O` silently binds
 * to whatever unrelated type is left in that collapsed position (observed:
 * `string`, `unwrap()`'s false-branch type) instead of the real output type.
 * Matching `true` and `false` as separate literal branches keeps `H` fixed to
 * a literal on each side, so the `H`-conditional members never collapse and
 * `O` infers correctly.
 */
export type AgentOutput<
  D extends AgentDefinitions,
  TName extends keyof D,
> = D[TName] extends RunnableAgent
  ? never
  : D[TName] extends RunnableAgent<infer O, true>
    ? O
    : never;

/** Whether `D[TName]` was built with an `output` schema. */
export type AgentHasOutput<D extends AgentDefinitions, TName extends keyof D> =
  D[TName] extends RunnableAgent<unknown, infer H> ? H : false;

/**
 * `bureau.tasks.start`'s handle type, name-keyed and DISTRIBUTIVE over `TName`
 * (review round 2, Codex) — required whenever a caller's static `name` type
 * is a union spanning both a schema-backed and a schema-less agent (e.g. a
 * name read from a variable typed `'schema' | 'plain'`, or a generic helper
 * forwarding a caller-supplied literal union). `AgentOutput`/`AgentHasOutput`
 * key off `D[TName]` — an indexed access, not a naked type-parameter
 * reference — so neither one distributes over a union `TName` on its own;
 * wrapping them in `AgentRun<AgentOutput<D, TName>, AgentHasOutput<D,
 * TName>>` directly (as `BureauTasks.start`'s signature could) computes `O`/`H`
 * against the COLLAPSED union `D[TName1] | D[TName2]` once, which can
 * resolve `AgentHasOutput` to the non-literal `boolean` and make `AgentRun`
 * select its `H = false` conditional branch regardless of which name was
 * actually passed — `unwrap()` then types as `Promise<string>` even for a
 * call that resolves to the schema'd agent at runtime, an unsound
 * `Promise<string>` promise where a real caller gets back a parsed object.
 * The `TName extends TName ? ... : never` idiom is TypeScript's standard way
 * to force distribution over an otherwise inert type-parameter position:
 * inside that true branch, `TName` is narrowed to ONE union member at a
 * time as the conditional expands, so `AgentOutput`/`AgentHasOutput`
 * evaluate correctly per member and the results union together as
 * `AgentRun<O1, H1> | AgentRun<O2, H2> | ...` — never collapsed.
 */
export type AgentRunForName<
  D extends AgentDefinitions,
  TName extends keyof D & string,
> = TName extends TName ? AgentRun<AgentOutput<D, TName>, AgentHasOutput<D, TName>> : never;

export interface AgentCatalogEntry<
  D extends AgentDefinitions,
  TName extends keyof D & string = keyof D & string,
> {
  readonly name: TName;
  readonly agent: D[TName];
}

/** COR-2429 — how {@link BureauAgentCatalog.find} treats an agent a person disabled. */
export interface AgentFindOptions {
  /**
   * `true` for a run that already started and is being resumed: a disabled agent still finishes
   * what it was doing, as a file agent's run resumes from its snapshot, and starts nothing new.
   * Omitted, a disabled agent is not found.
   */
  readonly includeDisabled?: boolean | undefined;
}

/**
 * Read-only, immutable inspection surface over a fixed `AgentDefinitions`
 * map — `bureau.agents`. Nothing here mutates the catalog; the map itself is
 * fixed for the bureau's lifetime (AB-15).
 */
export interface BureauAgentCatalog<D extends AgentDefinitions> {
  /** Compile-time-safe lookup — only a literal key of `D` type-checks. */
  get<TName extends keyof D & string>(name: TName): D[TName];
  /**
   * Runtime lookup for a name that arrived as a plain `string` (an HTTP path
   * parameter, a webhook payload). TypeScript cannot narrow a runtime string
   * back to a literal key, so the return type widens to `AnyRunnableAgent` —
   * `AgentDefinitions`' own two-member union value bound, not the collapsed
   * `RunnableAgent<unknown, boolean>` (review finding, PRRT_kwDORvupsc6elgnG):
   * that single-instantiation shape forces `AgentRun<O, H>.unwrap()`'s
   * `H`-conditional to pick its `false` branch regardless of which agent
   * actually matched, so `find(name)!.run(...).unwrap()` was unsoundly typed
   * `Promise<string>` even when the runtime match is schema-backed and
   * returns the parsed object. The two-member union sidesteps the
   * conditional the same way `AgentDefinitions` itself does — see its doc
   * comment.
   */
  find(name: string, options?: AgentFindOptions): AnyRunnableAgent | undefined;
  /**
   * COR-2429 — the agent `name` for a run that is starting, after reading the disabled gate of
   * `name` from the store again: another Bureau on the same store may have disabled it since this
   * one last read it. Every path that starts a run on an agent by name (a child, a workflow step, a
   * goal attempt) asks this before it starts, and `find` after it in the same turn sees what it read.
   */
  findToStart(name: string): Promise<AnyRunnableAgent | undefined>;
  /**
   * Narrows a runtime `string` to a known literal key of `D` where
   * TypeScript permits it (a type predicate) — `if (catalog.has(name))`
   * lets `catalog.get(name)` (literal-key-only) compile on the narrowed
   * `name` inside that branch, without a cast.
   */
  has(name: string): name is keyof D & string;
  /** Definition order — the order `Object.keys(agents)` produced. */
  names(): Array<keyof D & string>;
  entries(): Array<AgentCatalogEntry<D>>;
  query(predicate: (entry: AgentCatalogEntry<D>) => boolean): Array<AgentCatalogEntry<D>>;
  /**
   * The `'general'`-projection form of the named agent's `AgentGenerationProfile`
   * (AB-64 AC8, AB-247/mod-02e) — every descriptor redacted through
   * `projectDescriptor(descriptor, 'general')`, and `projection: 'general'`
   * stamped on the returned profile itself, per AB-34's "a caller reads
   * which projection it received" contract. `undefined` for a name this
   * catalog does not hold — never a fabricated default profile for an
   * unknown name; that's a distinct case from a known agent with no
   * `generationProfile` of its own, which `readGenerationProfile`'s
   * `mode: 'opaque'` fallback already covers.
   *
   * Computed once per agent at `createAgentCatalog` call time and cached, so
   * repeated reads for the same name return the identical object by
   * reference. Synchronous, side-effect-free: no network input or output,
   * no clock read, no background work — never a channel for request-time
   * provider configuration (AB-64's AB-15/AB-22 boundaries, AC9).
   */
  generationProfile(name: string): AgentGenerationProfile | undefined;
  /**
   * COR-2230 — what a durable run of the code agent `name` pins about its definition: the version
   * of a plugin's agent (its own `version`, else its plugin's) and the hash of the overrides in
   * force, which is the empty set's hash while none is saved. Read from the same overrides
   * {@link find} builds the agent from, so the pin describes the agent a run is handed. Those are the
   * overrides this Bureau last read from the store; a caller that compares a pin another Bureau
   * recorded calls `overrides.reload(name)` first. A built-in
   * agent has no version. `undefined` for a file agent, which pins its own definition hash, and for
   * a name no code agent holds.
   */
  definitionPin(name: string): AgentDefinitionPin | undefined;
  /**
   * Every agent the deployment has, code-defined and file-based together (COR-1524): code agents
   * first in definition order, then file agents by identifier. A file that cannot be used is
   * listed with `state: 'invalid'` and a typed `problem`. Unlike {@link names} and
   * {@link entries}, which describe the code-defined map the type parameter `D` types, this view
   * is by runtime string.
   */
  list(): readonly AgentListing[];
  /**
   * One agent as an editor needs it, or `undefined` when no agent has that identifier. For a file
   * agent it reads the file now: the listing fields, the file's exact `text`, and the
   * `definition` it parses to, all describing the same bytes as `definitionHash`. A code-defined
   * agent has neither a file nor a definition Bureau can show, so both are `null`. `reader` is the
   * person who reads it, for whom each reference document says whether it changed (COR-3670).
   */
  detail(id: string, reader?: string): Promise<AgentFileDetail | undefined>;
  /**
   * The models the named agent allows a session to be switched to, and the one its next step would
   * use with no override, against the deployment's model catalog as it is now (COR-1708), or
   * `undefined` when no agent has that name. A file agent is selectable within its `models` list;
   * a code-defined agent reports what its generation profile says.
   */
  models(name: string, hides?: HiddenModel): AgentModels | undefined;
  /**
   * COR-3235 — the agents a caller from whom `hides` withholds rows may not start: a code agent
   * whose own model is withheld (no problem), and a file agent that is not ready over the rows
   * that caller reads, with what is wrong with it.
   */
  withheld(hides: HiddenModel): ReadonlyMap<string, AgentFileProblem | undefined>;
  /**
   * COR-3670 — why a start of `name` is refused when its Worker, or that of an agent below it, is
   * the reason: what the listing says to a caller from whom `hides` withholds rows. `undefined`
   * for an agent that can start, or that can't for any other reason.
   */
  workerRefusal(name: string, hides?: HiddenModel): string | undefined;
  /** COR-3670 — where the file agent `name` runs, when that is a paired Worker. */
  workerChoice(name: string): AgentWorkerChoice | undefined;
  /** The tools an agent file may name: the deployment's tool catalog, by name. */
  tools(): readonly AgentToolDescription[];
  /**
   * COR-2009 — add tools to the deployment's tool catalog while the Bureau runs, by the name an
   * agent file uses, as the host's own (`source: 'host'`, or `skill` for a tool whose metadata names
   * one): a tool source the host connected, whose tools are available without a restart. Every
   * agent file is checked again before it resolves, so a file that names one of them is ready. A
   * name Bureau or a plugin holds is refused (`CONFLICT`) and nothing is added; a name the host
   * already holds is replaced. Refused (`UNSUPPORTED_CAPABILITY`) by a Bureau with no agent source.
   */
  addTools(tools: Readonly<Record<string, Tool>>): Promise<void>;
  /**
   * The snapshots that have run for `id`, most recently run first. A snapshot is kept while any
   * run that references it is retained (`BureauRetentionOptions.tasks`) and pruned after the last.
   */
  revisions(
    id: string,
    mayReadRun?: (runId: string) => Promise<boolean>,
  ): Promise<readonly AgentRevision[]>;
  /**
   * The saved versions of file agents (COR-1815), which are kept apart from the runs that used
   * them: every save, and every edit the directory watcher finds, is one version, whether or not
   * the agent ever ran. {@link revisions} lists what has run; this lists what was saved.
   */
  readonly versions: {
    /**
     * The versions of `id`, newest revision first, at most 50 plus any a retained run references.
     * Empty for a code-defined agent, an unknown identifier, or a Bureau with no agent source.
     */
    list(id: string): Promise<readonly AgentVersionRecord[]>;
    /**
     * Write the definition of version `revision` back as a new revision, if the file still hashes
     * to `expectedHash`. See `AgentFileVersions.restore` for the failures.
     */
    restore: AgentFileVersions['restore'];
  };
  /**
   * COR-2009, COR-2228 — the saved overrides of the code agents the catalog runs (the built-in
   * agents the host defines, and the agents of running plugins): what a person changed on one (its
   * tools and how each asks, guardrails, limits, model, switchable models, effort and
   * instructions), each save numbered as a version that can be restored like a file agent's. An
   * agent never changed has none; an agent file, a disabled plugin's agent, and an agent with no
   * definition resolver take none.
   */
  readonly overrides: CodeAgentOverrides;
  /**
   * COR-2429 — disable the agent `id`, durably, saved as by `options.disabledBy`: it stays listed
   * as `disabled` and can still be read ({@link detail}, {@link models}, its versions, overrides,
   * chats and memory), and {@link find}, which every start of a run by an agent's name asks, no
   * longer holds it, so no run, chat, schedule, workflow step or hook can start on it. Disabling a disabled agent keeps its
   * first record and resolves `changed: false`. Resolves `undefined`, writing nothing, when the
   * catalog lists no agent `id` or lists it `unavailable` (a disabled plugin's agent, which runs
   * nothing already).
   */
  disable(
    id: string,
    options: { readonly disabledBy: string },
  ): Promise<AgentDisabledToggle | undefined>;
  /**
   * Whether {@link disable} would act on the agent `id`: the catalog lists it, and not as
   * `unavailable`. The one check `disable` makes before it writes, readable without writing, so a
   * dry run of a disable refuses an agent exactly as the real call does.
   */
  canDisable(id: string): boolean;
  /**
   * COR-2429 — enable the agent `id` again, so every lookup holds it as before, resolving whether
   * this call changed anything. Resolves `undefined`, writing nothing, when the catalog lists no
   * agent `id`; enabling an agent that is not disabled writes nothing and resolves
   * `{ changed: false }`.
   */
  enable(id: string): Promise<{ readonly changed: boolean } | undefined>;
  /** COR-2429 — whether a person disabled the agent `id`. */
  isDisabled(id: string): boolean;
  /**
   * Rescan the agent directory now, and when the model catalog has changed since the last scan,
   * revalidate against it. Resolves once the catalog reflects the directory. Without
   * `BureauOptions.agentSource` there is no directory to scan. COR-2009: it also reads the
   * overrides in force of every built-in agent again, so a version another process saved on the
   * same store applies from here.
   */
  refresh(): Promise<void>;
  /** Called after every rescan that added, changed, or removed a file agent. Returns its unsubscribe. */
  onChange(listener: (change: AgentCatalogChange) => void): () => void;
  /** The text and SHA-256 of an agent's file, the `expectedHash` of a later write. */
  read: AgentFileWriter['read'];
  /** Write a new agent file. Fails with `AgentFileConflictError` when the file exists. */
  create: AgentFileWriter['create'];
  /** Rewrite an agent file, keeping frontmatter keys Bureau does not know and the body. */
  update: AgentFileWriter['update'];
  /** Delete an agent file. */
  delete: AgentFileWriter['delete'];
  /** Publish and retire the two conditional source steps of a saved-ID change. */
  publishRenameTarget: AgentFileWriter['publishRenameTarget'];
  /** Retire the old source after its renamed references have cut over. */
  retireRenameSource: AgentFileWriter['retireRenameSource'];
  /** Whether this host owns the local admission recovery required to rename saved IDs. */
  readonly supportsSavedAgentRename: boolean;
  /** Change a saved file agent's durable identifier and its live references. */
  rename(
    from: string,
    to: string,
    options: {
      readonly expectedHash: string;
      readonly definition?: AgentFileDefinitionInput | undefined;
      readonly referenceDocuments?: readonly AgentReferenceDocument[] | undefined;
      /** Who asks (COR-3421), recorded as the renamed agent's editor. */
      readonly actor?: string | undefined;
      /** Which changes to approvals the `definition` may make, as `update` takes it. */
      readonly approvalChanges?: ApprovalChanges | undefined;
      /** The rows withheld from the caller, as `update` takes them. */
      readonly hides?: HiddenModel | undefined;
      /** The documents as the caller read them, as `update` takes them. */
      readonly expectedReferences?: readonly AgentReferenceDigest[] | undefined;
      /** The file the caller was shown (COR-3736), as `update` takes it. */
      readonly shownHash?: string | undefined;
    },
  ): Promise<AgentIdRenameRecord & Pick<AgentFileWriteResult, 'warning'>>;
  /**
   * COR-1873 — copy a plugin's read-only agent (`plugin:name`) into the owner's source as
   * `name.md`, with its tools unversioned. Fails with `AgentFileConflictError` when that file exists.
   *
   * COR-2009 — a plugin's code agent, whether its plugin runs or is disabled, is copied from what it
   * states about itself (`detail(id).codeDefinition`): its name, description, instructions, tools
   * (by the name the tool catalog holds, `plugin:tool` for its plugin's own), skills, and model. A
   * scripted or routed agent names no model, so the copy gets its first switchable model, or else
   * the first model of the deployment's catalog the model policy allows; with none, it fails with
   * `AgentFileError` `unknown-model` and writes nothing. The copy is checked like any new file, so a
   * tool no plugin contributes refuses it with `unknown-tool`. COR-2236 — a tool of a disabled
   * plugin is kept as `plugin:tool`: the copy is written, and listed `needs-setup` until the plugin
   * is enabled.
   *
   * COR-2231 — the result names what the copy loses in `dropped`: for a code agent, each of
   * `generate`, `stopWhen`, `approvals`, `outputSchema` and `guardrails` the agent has and a file
   * cannot state. A copy of a file agent loses nothing, so its `dropped` is empty.
   *
   * With `approvalChanges` `stricter`, each tool of the copy asks as it does in the source or as it
   * does by default, whichever is stricter. A code agent whose own toolbox holds approval rules
   * cannot be compared, so its copy is refused with an `ApprovalLooseningError`.
   */
  duplicate: (
    id: string,
    options?: Parameters<AgentFileWriter['duplicate']>[1],
  ) => Promise<AgentDuplicateResult>;
  /** Creates a text reference document beside a saved agent and adds it to its definition. */
  addReference: AgentFileWriter['addReference'];
}

/** A behavior of a code agent that an agent file cannot state, so a copy of the agent loses it (COR-2231). */
export const DROPPED_CODE_AGENT_BEHAVIORS = [
  'generate',
  'stopWhen',
  'approvals',
  'outputSchema',
  'guardrails',
] as const;

export type DroppedCodeAgentBehavior = (typeof DROPPED_CODE_AGENT_BEHAVIORS)[number];

/** What `BureauAgentCatalog.duplicate` reports: the new file, and what its source had that the file does not (COR-2231). */
export interface AgentDuplicateResult extends AgentFileWriteResult {
  readonly dropped: DroppedCodeAgentBehavior[];
}

/**
 * COR-2009 — a code agent Bureau knows but cannot run: one a disabled plugin ships. It is listed
 * `unavailable` so it can be read and duplicated; no run can start on it.
 */
export interface UnavailableCodeAgent {
  /** Its identifier, `plugin:name`. */
  readonly id: string;
  /** The plugin that ships it. */
  readonly plugin: string;
  /** The agent, read only for what it states about itself and never run. */
  readonly agent: AnyRunnableAgent;
  /** `hidden` keeps this disabled plugin agent out of Chat's picker as it was while running. */
  readonly visibility?: 'hidden' | undefined;
  /** Why it cannot run. */
  readonly unavailable: AgentUnavailability;
}

/**
 * COR-2233 — what a plugin says about one of its code agents beyond the agent itself: the version
 * a run pins (its own `version`, else the plugin's), and the `title` and `visibility` its listing
 * carries.
 */
export interface CodeAgentDetails {
  /** The plugin that ships the agent. */
  readonly plugin: string;
  /** The version a run of the agent pins: the agent's own, else its plugin's. */
  readonly version: string;
  /** The listing's label, when the plugin gives one. */
  readonly title?: string | undefined;
  /**
   * `hidden` marks the agent in its listing (`bureau.agents.list` still lists it, with
   * `visibility: "hidden"`, and a client that offers agents for a chat leaves it out); any other
   * value lists it unmarked.
   */
  readonly visibility?: 'chat' | 'hidden' | undefined;
}

/** Who last edited agent `id` as it is now, or its `revision` (COR-3421). */
export type AgentEditorRead = (
  id: string,
  revision?: number,
  hash?: string,
) => Promise<DefinitionEditor>;

/**
 * Options for {@link createAgentCatalog}. The catalog defaults `selectorAvailable`
 * to `false`. `createBureau` sets it to `true` so the generation profile of a
 * `selectable` agent reports `selector: 'available'`. Other modes keep their
 * original selector status.
 */
export interface CreateAgentCatalogOptions {
  readonly selectorAvailable?: boolean;
  /** The agents loaded from `BureauOptions.agentSource` (COR-1524). */
  readonly files?: AgentFileCatalog | undefined;
  /** Whether the host owns the recovery required to rename saved agent identifiers. */
  readonly supportsSavedAgentRename?: boolean | undefined;
  /** The Bureau-owned coordinator for a saved file-agent identifier change. */
  readonly rename?:
    | ((
        from: string,
        to: string,
        expectedHash: string,
        definition?: AgentFileDefinitionInput,
        referenceDocuments?: readonly AgentReferenceDocument[],
        actor?: string,
        approvalChanges?: ApprovalChanges,
        hides?: HiddenModel,
        expectedReferences?: readonly AgentReferenceDigest[],
        shownHash?: string,
      ) => Promise<AgentIdRenameRecord & Pick<AgentFileWriteResult, 'warning'>>)
    | undefined;
  /** Where the last editor of each agent revision is kept (COR-3421). */
  readonly definitionEditors?: DefinitionEditorStore | undefined;
  /** Hands the composer the host-internal read of an agent's last editor (COR-3421). */
  readonly publishEditorOf?: ((read: AgentEditorRead) => void) | undefined;
  /** Hands the composer the read of who saved a code agent's pinned overrides (COR-3422). */
  readonly publishEditorsOfHash?: ((read: CodeAgentOverrides['editorsOfHash']) => void) | undefined;
  /** Where file agents' run snapshots live. */
  readonly snapshots?: AgentSnapshotStore | undefined;
  /**
   * The deployment's model catalog as it is now, read on every {@link BureauAgentCatalog.models}
   * call because the catalog can be replaced. Defaults to an empty catalog.
   */
  readonly descriptors?: (() => readonly BackendDescriptor[]) | undefined;
  /**
   * The model policy as it is now, read on every {@link BureauAgentCatalog.models} call because
   * settings can change it. The models it forbids are marked `denied` (COR-1996). Defaults to none.
   */
  readonly modelPolicy?: (() => BureauModelPolicyOptions | undefined) | undefined;
  /**
   * What {@link BureauAgentCatalog.addTools} does (COR-2009). Omitted, it refuses, because there is
   * no tool catalog to add to.
   */
  readonly addTools?: ((tools: Readonly<Record<string, Tool>>) => Promise<void>) | undefined;
  /**
   * COR-2009 — the code agents of disabled plugins, listed after the code-defined agents as
   * `unavailable`. `find`, `has`, `get` and `models` do not hold them, so no run starts on one. An
   * identifier the code-defined map already holds is not listed again.
   */
  readonly unavailable?: readonly UnavailableCodeAgent[] | undefined;
  /**
   * COR-2233 — what the running plugins say about their code agents, by `plugin:name`. An agent
   * with none is a built-in agent the host defines.
   */
  readonly details?: Readonly<Record<string, CodeAgentDetails>> | undefined;
  /**
   * COR-2009 — where the code agents' override versions live. Defaults to a memory store,
   * which a restart forgets.
   */
  readonly overrides?: AgentOverrideStore | undefined;
  /**
   * COR-2429 — which agents a person disabled, read before the catalog is built. Defaults to a
   * memory store, which a restart forgets.
   */
  readonly disabled?: AgentDisabledStore | undefined;
  /**
   * COR-2236 — the tools (`plugin:name`) that disabled plugins contribute. `duplicate` names a
   * disabled plugin's code agent's own tools by them, so its copy keeps them and is `needs-setup`
   * until the plugin is enabled, instead of being refused with `unknown-tool`.
   */
  readonly unavailableTools?: readonly string[] | undefined;
  /** The levels saved for the deployment's tools, as {@link BureauOptions.savedToolApprovals} says. */
  readonly savedToolApprovals?: (() => Promise<SavedToolLevels>) | undefined;
  /**
   * COR-2009 — what applying a built-in agent's overrides to its runs needs from the deployment:
   * the model resolver, the tool catalog, the plugin guardrails, the approval secret and the
   * Bureau's services. `find`, `models`, `generationProfile`, `detail` and `tools` answer for a
   * built-in agent with its overrides in force (`code-agent-effective.ts`). Omitted, a run of an
   * overridden agent gets no catalog tool, no plugin guardrail and no model the catalog resolves.
   */
  readonly codeAgentRuns?:
    Omit<EffectiveCodeAgentDeployment, 'descriptors' | 'modelPolicy'> | undefined;
}

/**
 * Builds the immutable `BureauAgentCatalog` view over a fixed
 * `AgentDefinitions` map. `Object.entries` preserves string-key insertion
 * order, so `names()`/`entries()`/`query()` iterate in the exact order
 * `agents` was written in — the "preserve definition order" contract.
 *
 * `find`/`has` are exact-key lookups. The predecessor `AgentRegistry.query()`
 * matched `text` against agent name/description case-insensitively; that
 * shape doesn't survive here, because `find`/`get`/`has` narrow (or must
 * narrow) on an exact name so `has` narrowing a literal string to `keyof D`
 * isn't undermined by a lookup that silently accepts a differently-cased name
 * it wouldn't `.get()`. An agent's optional `description` and
 * `skillDescriptors` (COR-1301) ride on the returned `RunnableAgent` object
 * itself, so `get`/`entries` surface them with the object's identity
 * unchanged. A case-insensitive *search* is still available through `query(predicate)`,
 * where the predicate can lower-case both sides itself.
 */
export function createAgentCatalog<D extends AgentDefinitions>(
  agents: D,
  options?: CreateAgentCatalogOptions,
): BureauAgentCatalog<D> {
  const selectorAvailable = options?.selectorAvailable ?? false;
  const files = options?.files;
  const snapshots = options?.snapshots;
  const descriptors = options?.descriptors ?? (() => []);
  const modelPolicy = options?.modelPolicy ?? (() => undefined);
  // A file agent is rebuilt whenever its file changes, so its profile is cached by the object.
  const fileAgentProfiles = new WeakMap<object, AgentGenerationProfile>();
  const requireFiles = (): AgentFileCatalog => {
    if (files === undefined) {
      throw new AgentFileError(
        'agent-directory-not-configured',
        'This Bureau has no agent source. Pass BureauOptions.agentSource to use agent files.',
      );
    }
    return files;
  };
  // `Object.entries`/`Map` widen each value to the Record's own bound
  // (`RunnableAgent<never, false> | RunnableAgent<any, true>`), losing the
  // per-key precision `AgentCatalogEntry<D>` promises. The cast below
  // restores it: at runtime every entry genuinely IS `agents[name]`, so this
  // is a type-level-only correction, not a behavior change — TypeScript
  // cannot itself prove `Object.entries(agents)[i][1] extends D[TName]` for
  // a generic `D`, since `Object.entries`'s signature necessarily widens to
  // the Record's value bound.
  // Each entry is frozen individually, not just the outer `catalog` object
  // below — `entries()`/`query()` hand these exact objects out (not copies),
  // so a caller mutating a returned entry's `name`/`agent` would otherwise
  // desynchronize `names()`/`has()`/`get()`/`find()` from what `query()`
  // returns, despite the catalog's "fixed for the bureau's lifetime"
  // contract. This is real protection for a JavaScript caller or a
  // TypeScript caller reaching past the type system; freezing only the
  // catalog object would leave every entry it hands out just as mutable as
  // before.
  const entries = Object.entries(agents).map(
    ([name, agent]) => Object.freeze({ name, agent }) as AgentCatalogEntry<D>,
  );
  const byName = new Map<string, AgentCatalogEntry<D>>(entries.map((entry) => [entry.name, entry]));
  const unavailable = new Map<string, UnavailableCodeAgent>(
    (options?.unavailable ?? [])
      .filter((entry) => !byName.has(entry.id))
      .map((entry) => [entry.id, entry]),
  );
  // COR-2429: the one gate every lookup of an agent by name consults.
  const gate =
    options?.disabled ??
    createAgentDisabledStore({
      nowISO: options?.codeAgentRuns?.runtime?.clock.nowISO ?? (() => new Date().toISOString()),
    });
  /** `listing` as the gate has it: a disabled agent is listed `disabled`, and opts into nothing. */
  const gated = <L extends AgentListing>(listing: L): L =>
    listing.state !== 'unavailable' && gate.isDisabled(listing.id)
      ? { ...listing, state: 'disabled', a2a: false }
      : listing;
  const unavailableListing = (entry: UnavailableCodeAgent): AgentListing => ({
    id: entry.id,
    source: 'code',
    state: 'unavailable',
    name: entry.agent.name,
    description: entry.agent.description ?? null,
    a2a: false,
    owner: ownerOrLocal(undefined),
    definitionRevision: readGenerationProfile(entry.agent).revision,
    plugin: entry.plugin,
    unavailable: entry.unavailable,
    ...(entry.visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
  });
  /** A plugin's code agent (`plugin:name`), running or disabled, which `duplicate` copies from. */
  const pluginCodeAgent = (id: string): AnyRunnableAgent | undefined => {
    const disabled = unavailable.get(id);
    if (disabled !== undefined) return disabled.agent;
    return id.includes(':') ? byName.get(id)?.agent : undefined;
  };
  // A Map, so a code agent named `constructor` or `__proto__` reads no inherited member.
  const pluginDetails = new Map(Object.entries(options?.details ?? {}));
  /**
   * COR-2232 — what `duplicate(id)` would report as `dropped`, read from the same agent by the same
   * function, so a caller states the loss before any write. Empty for a file agent and a built-in one.
   */
  const droppedBeforeCopy = (id: string): DroppedCodeAgentBehavior[] => {
    const agent = pluginCodeAgent(id);
    return agent === undefined ? [] : droppedBehaviorsOf(agent, descriptors(), modelPolicy());
  };
  /**
   * COR-2234 — the version of the agent a copy was made from, as `from.version` compares it: a code
   * agent's own `version` else its plugin's (what a durable run pins), a file agent's `hash`; `null`
   * when that agent is not loaded or states none.
   */
  const versionNow = async (agentId: string): Promise<string | null> => {
    if (pluginCodeAgent(agentId) !== undefined) {
      return pluginDetails.get(agentId)?.version ?? null;
    }
    const source = await files?.detail(agentId);
    return source?.definitionHash ?? null;
  };
  const codeListing = (entry: AgentCatalogEntry<D>): AgentListing => {
    const details = pluginDetails.get(entry.name);
    return {
      id: entry.name,
      source: 'code',
      state: 'ready',
      name: entry.agent.name,
      description: entry.agent.description ?? null,
      a2a: false,
      owner: ownerOrLocal(undefined),
      definitionRevision: readGenerationProfile(entry.agent).revision,
      ...(details?.title === undefined ? {} : { title: details.title }),
      // Anything but the one value `hidden` lists the agent, so a plugin that is not typed cannot
      // hide an agent by a typo.
      ...(details?.visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
    };
  };
  // Computed once, here, not lazily per call — "cached, side-effect-free
  // read" (AC9) means a `generationProfile(name)` call is a plain Map
  // lookup, never a recomputation, so repeated reads for the same name
  // return the identical object by reference.
  const generationProfiles = new Map<string, AgentGenerationProfile>(
    entries.map((entry) => [
      entry.name,
      buildCatalogGenerationProfile(entry.agent, selectorAvailable),
    ]),
  );

  const overrideStore =
    options?.overrides ??
    createAgentOverrideStore({
      // COR-2009: a version is stamped on the Bureau's clock when the catalog has one.
      nowISO: options?.codeAgentRuns?.runtime?.clock.nowISO ?? (() => new Date().toISOString()),
    });
  const defaultApprovals = async (): Promise<ToolDefaults> => {
    const saved = await options?.savedToolApprovals?.();
    return defaultLevels(options?.codeAgentRuns?.toolCatalog?.() ?? {}, saved);
  };
  const overrides = createCodeAgentOverrides({
    store: overrideStore,
    codeAgents: new Map(
      entries.map(
        (entry) =>
          [
            entry.name,
            {
              tools: codeToolNames(entry.agent),
              resolvesRuns: hasDefinitionResolver(entry.agent),
              defaults: ownToolDefaults(entry.agent),
              ownRules: holdsOwnApprovalRules(entry.agent),
            },
          ] as const,
      ),
    ),
    defaultApprovals,
    isUnavailable: (id) => unavailable.has(id),
    listsOtherAgent: (id) => (files?.list() ?? []).some((listing) => listing.id === id),
    toolNames: () => new Set((files?.tools() ?? []).map((tool) => tool.name)),
    descriptors,
    modelPolicy,
    contributions: options?.codeAgentRuns?.contributions,
    definitionEditors: options?.definitionEditors,
  });
  options?.publishEditorsOfHash?.((id, hash) => overrides.editorsOfHash(id, hash));
  // A code agent's revision is its override version; a disabled plugin's agent cannot run.
  options?.publishEditorOf?.(async (id, revision, hash) => {
    const code = await overrides.editorOf(id, revision, hash);
    if (code !== undefined) return code;
    if (unavailable.has(id) || files === undefined) return UNKNOWN_EDITOR;
    return files.editorOf(id, revision, hash);
  });

  /**
   * The built-in agent `name` as a run gets it: with the overrides in force applied, rebuilt only
   * when they or the model catalog change. Any other agent is returned as it is.
   */
  interface EffectiveEntry {
    readonly overrides: object;
    readonly descriptors: readonly BackendDescriptor[];
    readonly agent: AnyRunnableAgent;
    profile?: AgentGenerationProfile;
  }
  const effectiveAgents = new Map<string, EffectiveEntry>();
  const effectiveEntry = (name: string, agent: AnyRunnableAgent): EffectiveEntry | undefined => {
    if (!overrides.isCodeAgent(name)) return undefined;
    const inForce = overrides.inForce(name);
    const catalogNow = descriptors();
    const cached = effectiveAgents.get(name);
    if (cached?.overrides === inForce && cached.descriptors === catalogNow) return cached;
    const entry: EffectiveEntry = {
      overrides: inForce,
      descriptors: catalogNow,
      agent: effectiveCodeAgent(agent, inForce, {
        ...options?.codeAgentRuns,
        descriptors,
        modelPolicy,
      }),
    };
    effectiveAgents.set(name, entry);
    return entry;
  };
  const effectiveOf = (name: string, agent: AnyRunnableAgent): AnyRunnableAgent =>
    effectiveEntry(name, agent)?.agent ?? agent;

  /** The check `disable` makes before it writes: the catalog lists the agent, and not as `unavailable`. */
  const disableTargetExists = (id: string): boolean => {
    const listing = catalog.list().find((candidate) => candidate.id === id);
    return listing !== undefined && listing.state !== 'unavailable';
  };

  const catalog: BureauAgentCatalog<D> = {
    // Same cast rationale as above: `byName.get(name)!.agent` is genuinely
    // `D[TName]` for a `TName` the caller supplied, but the `Map`'s own
    // value type is the widened `AgentCatalogEntry<D>['agent']`, which
    // TypeScript cannot narrow back to the caller's specific `TName`.
    get<TName extends keyof D & string>(name: TName): D[TName] {
      const entry = byName.get(name);
      if (!entry) {
        throw new Error(`Unknown agent "${name}"`);
      }
      return entry.agent as D[TName];
    },
    find(name, findOptions) {
      // COR-2429: every lookup of an agent by name comes through here, so a disabled agent is held
      // by none of them, except the resume of a run it already started.
      if (findOptions?.includeDisabled !== true && gate.isDisabled(name)) return undefined;
      const code = byName.get(name);
      return code === undefined ? files?.find(name) : effectiveOf(name, code.agent);
    },
    async findToStart(name) {
      await gate.reload(name);
      if (gate.isDisabled(name)) return undefined;
      const code = byName.get(name);
      return code === undefined ? files?.find(name) : effectiveOf(name, code.agent);
    },
    has(name): name is keyof D & string {
      return byName.has(name);
    },
    names() {
      return entries.map((entry) => entry.name);
    },
    entries() {
      return [...entries];
    },
    query(predicate) {
      return entries.filter(predicate);
    },
    generationProfile(name) {
      const code = byName.get(name);
      const effective = code === undefined ? undefined : effectiveEntry(name, code.agent);
      if (effective !== undefined && effective.agent !== code?.agent) {
        effective.profile ??= buildCatalogGenerationProfile(effective.agent, selectorAvailable);
        return effective.profile;
      }
      const cached = generationProfiles.get(name);
      if (cached !== undefined) return cached;
      const fileAgent = files?.find(name);
      if (fileAgent === undefined) return undefined;
      let profile = fileAgentProfiles.get(fileAgent);
      if (profile === undefined) {
        profile = buildCatalogGenerationProfile(fileAgent, selectorAvailable);
        fileAgentProfiles.set(fileAgent, profile);
      }
      return profile;
    },
    definitionPin(name) {
      if (!byName.has(name)) return undefined;
      const version = pluginDetails.get(name)?.version;
      return {
        ...(version === undefined ? {} : { agentPluginVersion: version }),
        agentOverrideHash: hashAgentOverrides(overrides.inForce(name)),
      };
    },
    list() {
      return [
        ...entries.map((entry) => gated(codeListing(entry))),
        ...[...unavailable.values()].map(unavailableListing),
        ...(files?.list() ?? []).map(gated),
      ];
    },
    async detail(id, reader) {
      const code = byName.get(id);
      if (code !== undefined) {
        return {
          ...gated(codeListing(code)),
          text: null,
          definition: null,
          dropped: droppedBeforeCopy(id),
          // COR-2009: a built-in agent as its runs get it, with the overrides in force.
          codeDefinition: describeCodeAgent(
            effectiveOf(id, code.agent),
            descriptors(),
            modelPolicy(),
          ),
        };
      }
      const disabled = unavailable.get(id);
      if (disabled !== undefined) {
        return {
          ...unavailableListing(disabled),
          text: null,
          definition: null,
          dropped: droppedBeforeCopy(id),
          codeDefinition: describeCodeAgent(disabled.agent, descriptors(), modelPolicy()),
        };
      }
      const fileDetail = await files?.detail(id, reader);
      const detail = fileDetail === undefined ? undefined : gated(fileDetail);
      const from = detail?.definition?.from;
      if (detail === undefined || from === undefined) return detail;
      // COR-2234: a copy states the version its source is at now, so a client compares the two
      // without a second read.
      return { ...detail, fromNow: await versionNow(from.agent) };
    },
    canDisable: disableTargetExists,
    async disable(id, disableOptions) {
      if (!disableTargetExists(id)) return undefined;
      return gate.disable(id, disableOptions);
    },
    async enable(id) {
      if (!catalog.list().some((candidate) => candidate.id === id)) return undefined;
      return { changed: await gate.enable(id) };
    },
    isDisabled(id) {
      return gate.isDisabled(id);
    },
    withheld(hides) {
      const withheld = new Map<string, AgentFileProblem | undefined>(files?.problemsSeenBy(hides));
      for (const [name, { agent }] of byName) {
        if (withholdsOwnModel(hides, effectiveOf(name, agent), descriptors())) {
          withheld.set(name, undefined);
        }
      }
      return withheld;
    },
    workerRefusal(name, hides) {
      const found = files?.workerProblemOf(name, hides);
      return found && `Agent "${found.agentName}" is unavailable: ${found.message}`;
    },
    workerChoice: (name) => files?.workerChoiceOf(name),
    models(name, hides) {
      const code = byName.get(name);
      const agent = code === undefined ? files?.find(name) : effectiveOf(name, code.agent);
      if (agent === undefined) return undefined;
      if (hides === undefined)
        return describeAgentModels(agent, descriptors(), modelPolicy(), true);
      // COR-3235: an agent that is withheld from this caller is not found.
      if (catalog.withheld(hides).has(name)) return undefined;
      return describeAgentModelsFor(hides, agent, descriptors(), modelPolicy(), true);
    },
    tools() {
      // A code-defined agent that names a catalog tool uses it too. Its `toolNames` come from
      // `createAgent`; an agent that states none uses none that can be told.
      const codeUsers = new Map<string, string[]>();
      for (const entry of entries) {
        for (const name of codeToolNames(effectiveOf(entry.name, entry.agent))) {
          codeUsers.set(name, [...(codeUsers.get(name) ?? []), entry.name]);
        }
      }
      return (files?.tools() ?? []).map((tool) => ({
        ...tool,
        users: [...tool.users, ...(codeUsers.get(tool.name) ?? [])].toSorted(),
      }));
    },
    async addTools(tools) {
      const add = options?.addTools;
      if (add === undefined) throw new Error('This catalog has no tool catalog to add tools to.');
      await add(tools);
    },
    revisions(id, mayReadRun) {
      return snapshots?.revisions(id, mayReadRun) ?? Promise.resolve([]);
    },
    versions: {
      list: async (id) => files?.versions.list(id) ?? [],
      restore: async (id, revision, writeOptions) =>
        requireFiles().versions.restore(id, revision, writeOptions),
    },
    overrides,
    async refresh() {
      await Promise.all([files?.refresh(), overrides.load(), gate.load()]);
    },
    onChange(listener) {
      return files?.onChange(listener) ?? (() => undefined);
    },
    read: async (id) => requireFiles().read(id),
    create: async (id, definition, writeOptions) =>
      requireFiles().create(id, definition, writeOptions),
    update: async (id, definition, writeOptions) =>
      requireFiles().update(id, definition, writeOptions),
    addReference: async (id, name, content, writeOptions) =>
      requireFiles().addReference(id, name, content, writeOptions),
    delete: async (id, writeOptions) => requireFiles().delete(id, writeOptions),
    publishRenameTarget: async (from, to, renameOptions) =>
      requireFiles().publishRenameTarget(from, to, renameOptions),
    retireRenameSource: async (id, renameOptions) =>
      requireFiles().retireRenameSource(id, renameOptions),
    supportsSavedAgentRename: files !== undefined && options?.supportsSavedAgentRename === true,
    rename: async (from, to, renameOptions) => {
      const rename = options?.rename;
      if (rename === undefined)
        throw new AgentFileError(
          'agent-directory-not-configured',
          'This Bureau has no saved-agent identifier change coordinator.',
        );
      return rename(
        from,
        to,
        renameOptions.expectedHash,
        renameOptions.definition,
        renameOptions.referenceDocuments,
        renameOptions.actor,
        renameOptions.approvalChanges,
        renameOptions.hides,
        renameOptions.expectedReferences,
        renameOptions.shownHash,
      );
    },
    duplicate: async (id, writeOptions) => {
      const agent = pluginCodeAgent(id);
      if (agent === undefined) {
        // A file agent's copy is its file's bytes, so it loses nothing.
        return { ...(await requireFiles().duplicate(id, writeOptions)), dropped: [] };
      }
      const writer = requireFiles();
      const { definition, dropped } = copyOfCodeAgent(id, agent, {
        descriptors: descriptors(),
        policy: modelPolicy(),
        toolNames: new Set([
          ...writer.tools().map((tool) => tool.name),
          ...(options?.unavailableTools ?? []),
        ]),
        version: pluginDetails.get(id)?.version,
      });
      let approvals: Readonly<Record<string, ToolApprovalMode>> = {};
      if (writeOptions?.approvalChanges === 'stricter') {
        const saved = await overrideStore.current(id);
        const names = definition.tools ?? [];
        approvals = approvalsOfCodeCopy(agent, names, saved.overrides, await defaultApprovals());
      }
      const written = await writer.create(
        id.slice(id.indexOf(':') + 1),
        Object.keys(approvals).length === 0 ? definition : { ...definition, approvals },
        writeOptions,
      );
      return { ...written, dropped };
    },
  };

  return Object.freeze(catalog);
}

/** What a code-defined agent states about itself, read from the agent object. See {@link AgentCodeDefinition}. */
function describeCodeAgent(
  agent: AnyRunnableAgent,
  descriptors: readonly BackendDescriptor[],
  policy: BureauModelPolicyOptions | undefined,
): AgentCodeDefinition {
  const models = describeAgentModels(agent, descriptors, policy);
  const named = (choice: { readonly provider: string; readonly model: string }) =>
    `${choice.provider}/${choice.model}`;
  const stated = agent as {
    readonly instructions?: unknown;
    readonly skills?: object | undefined;
  };
  return {
    name: agent.name,
    description: agent.description ?? null,
    model: models.default === null ? null : named(models.default),
    models: models.models.map(named),
    tools: codeToolNames(agent),
    skills: agentSkillNames(stated.skills),
    skillDescriptors: (agent.skillDescriptors ?? []).map((descriptor) => ({ ...descriptor })),
    instructions:
      typeof stated.instructions === 'string' && stated.instructions !== ''
        ? stated.instructions
        : null,
  };
}

/**
 * COR-2009 — the agent file a plugin's code agent `id` (`plugin:name`) is copied into: what it states
 * about itself, with each tool named as the tool catalog holds it (`plugin:tool` for one of its
 * plugin's own, whose code agents name them without the plugin) and a model a file can hold. See
 * {@link BureauAgentCatalog.duplicate}.
 */
function copyOfCodeAgent(
  id: string,
  agent: AnyRunnableAgent,
  deployment: {
    readonly descriptors: readonly BackendDescriptor[];
    readonly policy: BureauModelPolicyOptions | undefined;
    readonly toolNames: ReadonlySet<string>;
    /** COR-2234 — the version drift pinning compares; a code agent with none writes no `from`. */
    readonly version: string | undefined;
  },
): { readonly definition: AgentFileDefinitionInput; readonly dropped: DroppedCodeAgentBehavior[] } {
  const { descriptors, policy, toolNames, version } = deployment;
  const plugin = id.slice(0, id.indexOf(':'));
  const stated = describeCodeAgent(agent, descriptors, policy);
  const models = describeAgentModels(agent, descriptors, policy);
  const named = (choice: { readonly provider: string; readonly model: string }) =>
    `${choice.provider}/${choice.model}`;
  const allowed = models.models.filter((choice) => choice.denied !== true).map(named);
  const fallback = descriptors.find(
    (row) =>
      isOfferedCatalogRow(row) &&
      row.availability !== 'unavailable' &&
      modelPolicyDenialOf(row, policy) === undefined,
  );
  const model =
    (models.default !== null && models.default.denied !== true
      ? named(models.default)
      : undefined) ??
    allowed[0] ??
    (fallback === undefined ? undefined : named(fallback));
  if (model === undefined) {
    throw new AgentFileError(
      'unknown-model',
      `"${id}" names no model, and the deployment's model catalog has none its copy may use.`,
    );
  }
  const local = id.slice(plugin.length + 1);
  const definition: AgentFileDefinitionInput = {
    name: stated.name === '' || stated.name === '(agent)' ? local : stated.name,
    description: stated.description,
    model,
    ...(allowed.length > 1 && allowed.includes(model) ? { models: allowed } : {}),
    tools: stated.tools.map((tool) =>
      !toolNames.has(tool) && toolNames.has(`${plugin}:${tool}`) ? `${plugin}:${tool}` : tool,
    ),
    card: stated.skillDescriptors,
    ...(stated.skills.length === 0 ? {} : { skills: stated.skills }),
    // COR-2234: where the copy came from, as a version a later read compares.
    ...(version === undefined || version === '' ? {} : { from: { agent: id, version } }),
    instructions: stated.instructions ?? '',
  };
  return { definition, dropped: droppedBehaviorsOf(agent, descriptors, policy) };
}

/** Whether a code agent was made with a toolbox or permissions of its own, whose rules cannot be read. */
function holdsOwnApprovalRules(agent: object): boolean {
  return (agent as { readonly approvals?: unknown }).approvals === true;
}

/** The levels a code agent's own tools are enforced at by default, for each tool it describes. */
function ownToolDefaults(agent: object): ReadonlyMap<string, ToolApprovalMode> {
  const { toolCapabilities } = agent as { readonly toolCapabilities?: unknown };
  if (!(toolCapabilities instanceof Map)) return new Map();
  return new Map(
    [...(toolCapabilities as ReadonlyMap<string, ToolDeclaration>)].map(([name, declaration]) => [
      name,
      declaredDefaultLevel(declaration),
    ]),
  );
}

/**
 * What a copy of a plugin's code agent states so that no tool in it asks for less than it does in
 * the agent, with its saved `overrides`, or by default. `names` are the copy's tools, in the order
 * of the agent's own. An agent whose own rules are in force is refused: they cannot be compared.
 */
function approvalsOfCodeCopy(
  agent: AnyRunnableAgent,
  names: readonly string[],
  overrides: AgentOverrides,
  copyDefaults: ToolDefaults,
): Readonly<Record<string, ToolApprovalMode>> {
  const ruled = holdsOwnApprovalRules(agent) && !rebuildsToolbox(overrides);
  assertApprovalChange('stricter', { unread: ruled ? 'own-toolbox' : undefined }, {});
  const own = codeToolNames(agent);
  const defaults = ownToolDefaults(agent);
  const stated = new Map(Object.entries(overrides.approvals ?? {}));
  return copiedApprovals(
    names.map((name, index) => {
      const source = own[index] ?? name;
      return {
        name,
        entry: stated.get(source) ?? stated.get(name),
        // Beside it stands the level the deployment has for the copy's tool, saved ones included.
        sourceDefault: defaults.get(source) ?? copyDefaults.defaultOf(source),
      };
    }),
    copyDefaults,
  );
}

/**
 * COR-2231 — what a code agent has that a file cannot state: its own `generate` where it names no
 * model (a scripted or routed agent), and the stop condition, approval rules, output schema and
 * guardrails it declares. Each is listed only when the agent has it. COR-2232 — `duplicate` reports
 * this after the write and the source's detail before it, both from here.
 */
function droppedBehaviorsOf(
  agent: AnyRunnableAgent,
  descriptors: readonly BackendDescriptor[],
  policy: BureauModelPolicyOptions | undefined,
): DroppedCodeAgentBehavior[] {
  const hasOwnGenerate = describeAgentModels(agent, descriptors, policy).default === null;
  const stated = agent as {
    readonly stopWhen?: unknown;
    readonly guardrails?: unknown;
  };
  const has: Record<DroppedCodeAgentBehavior, boolean> = {
    generate: hasOwnGenerate,
    stopWhen: stated.stopWhen !== undefined,
    approvals: holdsOwnApprovalRules(agent),
    outputSchema: agent.hasOutput,
    guardrails: stated.guardrails !== undefined,
  };
  return DROPPED_CODE_AGENT_BEHAVIORS.filter((behavior) => has[behavior]);
}

/**
 * The tool names a code-defined agent states (`StandaloneAgent.toolNames`), or none for an agent
 * that is not a `createAgent` result or states anything else. A runnable agent may be any object
 * with a `run`, so the property is checked rather than trusted.
 */
export function codeToolNames(agent: object): readonly string[] {
  const names = (agent as { readonly toolNames?: unknown }).toolNames;
  return Array.isArray(names) && names.every((name) => typeof name === 'string') ? names : [];
}

/**
 * Builds the `'general'`-projection `AgentGenerationProfile` `createAgentCatalog`
 * caches for one agent: reads the agent's own profile (or the frozen
 * `mode: 'opaque'` default `readGenerationProfile` falls back to), projects
 * every descriptor to `'general'`, and — for a `'selectable'` agent only —
 * reports `selector: 'available'` when `selectorAvailable` is `true`.
 * `selectorAvailable` never affects a non-`'selectable'` agent's `selector`,
 * which stays whatever `readGenerationProfile` reported (`'unavailable'` for
 * every mode `createAgent`/`createLazyAgent` can produce today).
 */
function buildCatalogGenerationProfile(
  agent: AnyRunnableAgent,
  selectorAvailable: boolean,
): AgentGenerationProfile {
  const profile = readGenerationProfile(agent);
  const descriptors = Object.freeze(
    profile.descriptors.map((descriptor) => projectDescriptor(descriptor, 'general')),
  );
  const selector: AgentGenerationProfile['selector'] =
    profile.mode === 'selectable' && selectorAvailable ? 'available' : profile.selector;
  return Object.freeze({
    ...profile,
    projection: 'general',
    descriptors,
    selector,
  });
}

/**
 * What an agent's model takes in the way of media, as `bureau.agents.list` serves it (COR-1548).
 * A client reads it to decide which files to offer, before any file is uploaded.
 */
export type AgentMediaCapabilities = {
  /** For each modality, whether the model takes it as input and whether it puts it out. */
  readonly modalities: Record<string, { input: boolean; output: boolean }>;
  /** The MIME families the model takes (`image`, `audio`, `video`, `document`, `text`, ...). */
  readonly mimeFamilies: string[];
  /** The per-part byte limits the model states. A modality absent here states none. */
  readonly mediaLimits: { modality: string; maxBytes: number }[];
};

/**
 * The media capabilities the model descriptors behind an agent state, or `null` when there are
 * none (an opaque generate the catalog cannot look inside, so it claims nothing). Several
 * descriptors, as a routed agent has, collapse to what every one of them takes and the smallest
 * limit any of them states, because a client cannot know which route a run will take and must not
 * offer a file one of them would refuse. Only per-part byte limits are carried; an aggregate or
 * duration limit has no use before the file exists.
 */
export function mediaCapabilitiesOf(
  descriptors: readonly BackendDescriptor[],
): AgentMediaCapabilities | null {
  const [first, ...rest] = descriptors;
  if (first === undefined) return null;
  const modalities: Record<string, { input: boolean; output: boolean }> = {};
  for (const modality of Object.keys(first.modalities)) {
    const every = (pick: 'input' | 'output') =>
      descriptors.every(
        (descriptor) =>
          (descriptor.modalities as Record<string, { input: boolean; output: boolean }>)[
            modality
          ]?.[pick] === true,
      );
    modalities[modality] = { input: every('input'), output: every('output') };
  }
  const mimeFamilies = first.mimeFamilies.filter((family) =>
    rest.every((descriptor) => descriptor.mimeFamilies.includes(family)),
  );
  const smallest = new Map<string, number>();
  for (const descriptor of descriptors) {
    for (const limit of descriptor.mediaLimits) {
      if (limit.scope !== 'per-part' || typeof limit.maxBytes !== 'number') continue;
      const known = smallest.get(limit.modality);
      smallest.set(
        limit.modality,
        known === undefined ? limit.maxBytes : Math.min(known, limit.maxBytes),
      );
    }
  }
  return {
    modalities,
    mimeFamilies,
    mediaLimits: [...smallest].map(([modality, maxBytes]) => ({ modality, maxBytes })),
  };
}
