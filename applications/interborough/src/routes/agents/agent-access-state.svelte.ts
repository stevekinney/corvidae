/**
 * The Access tab's state (board PageAgent, rows 38l to 39k): which tools an agent may call and when
 * each asks first, the skills it may activate, the plugin guardrails it runs, and its spend limit
 * per chat, filled from the agent's file.
 *
 * Each change saves at once (rows 39h to 39k). A row applies its change to the state, which marks
 * that row `saving`, and the write goes into a queue, so writes go one at a time and each names the
 * hash the one before it returned. A write that fails undoes its own row's change and marks the row
 * `failed`, with a retry that applies the change again; no version is saved. A queued change that a
 * write before it already carried is not written again.
 *
 * Only a row's latest change is undone. When a write fails while a later change of the same row
 * still waits, the row keeps that later value for the later write to carry, and the failed change
 * is undone only if that later write fails too, so a late failure never overwrites a newer choice.
 *
 * The spend limits are written as last applied, never as either field's text, so an amount typed
 * and refused is never written by another row's save.
 *
 * Every write sends a whole definition, because `bureau.agents.definitions.update` removes `tools`
 * and `models` when they are left out. The keys the tab does not edit (`limits.steps`,
 * `limits.tools`, `references`, `retry`, `compaction`, `hooks`) are left out of the write, which
 * keeps the file's value.
 *
 * `approvals` may only name a tool the file lists, or the Bureau refuses the write, so a tool that
 * is not allowed has its approval left out of the write. The approval itself is kept in the state,
 * so allowing the tool again restores what was chosen instead of loosening it. A tool the file says
 * nothing about shows its own default (`defaultAsks`); a level picked for it is written, except
 * `on-changes` on a tool whose default that is, which is what the file saying nothing runs.
 *
 * `skills` is written whole, so a skill the file names that the host no longer offers stays until
 * someone withdraws it. A file with no list keeps none until a skill is granted.
 *
 * An agent the page cannot write (one defined in code, or a plugin's) gets a state too, with no
 * writer, so the tab shows the same table read-only.
 */
import { SvelteMap } from 'svelte/reactivity';

import {
  agentFaultOf,
  guardrailEntriesFor,
  guardrailEntryId,
  workerOf,
  type AgentCatalog,
  type AgentDefinitionInput,
  type AgentDetail,
  type AgentLimitsInput,
  type ToolApproval,
} from '~/src/lib/agent-definitions.ts';
import type { Skill } from '~/src/lib/bureau-skills.ts';
import { LIMIT_BOUNDS, parseLimit } from '~/src/routes/agent-editor/agent-editor-state.svelte.ts';
import {
  defaultAsks,
  matchesFilter,
  matchesToolFilter,
  toolGroup,
  toolHeading,
} from '~/src/routes/capabilities/capability-presentation.ts';

/** One row of the tools table: a tool the host offers, or one the file lists that the host no longer does. */
export type AccessTool = {
  readonly name: string;
  /** The catalog's entry, or `undefined` for a tool the file lists and the host no longer offers. */
  readonly catalog: AgentCatalog['tools'][number] | undefined;
  /** The Asks level the tool has when the file says nothing about it. */
  readonly fallback: ToolApproval;
};

/** What a tool the host no longer offers asks when the file says nothing: the Bureau's own default. */
export const DEFAULT_APPROVAL: ToolApproval = 'on-changes';

/** The key of the group of tools the file lists that the host no longer offers. */
export const RETIRED_GROUP = 'retired';

/** The key of the group of tools Bureau adds, which the table shows first. */
const BUILT_IN_GROUP = 'bureau:';

/** One collapsible group of the tools table: the rows of one source (row 38m). */
export interface AccessGroup {
  /** The source's key, which its segment reports too. */
  readonly key: string;
  /** The source as its rows say it ("Built in", "Github"), or `undefined` for the retired group. */
  readonly label: string | undefined;
  readonly rows: readonly AccessTool[];
}

/**
 * The rows put into their groups: Built in first, the other sources by name, and the tools the host
 * no longer offers last, each group's rows in the order the catalog gave them.
 */
export function groupAccessRows(rows: readonly AccessTool[]): AccessGroup[] {
  const groups = new Map<string, { label: string | undefined; rows: AccessTool[] }>();
  for (const row of rows) {
    const { key, label } =
      row.catalog === undefined ? { key: RETIRED_GROUP, label: undefined } : toolGroup(row.catalog);
    const group = groups.get(key) ?? { label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([leftKey, left], [rightKey, right]) => {
      if (leftKey === rightKey) return 0;
      if (leftKey === BUILT_IN_GROUP || rightKey === RETIRED_GROUP) return -1;
      if (rightKey === BUILT_IN_GROUP || leftKey === RETIRED_GROUP) return 1;
      return (left.label ?? '').localeCompare(right.label ?? '');
    })
    .map(([key, group]) => ({ key, label: group.label, rows: group.rows }));
}

/** Whether a row matches what was typed in the toolbar's search: by its name for a person or its identifier. */
export function matchesAccessRow(row: AccessTool, typed: string): boolean {
  return row.catalog === undefined
    ? matchesFilter(row.name, typed)
    : matchesToolFilter(row.catalog, typed);
}

/** The name a row shows: the tool's name for a person, or its identifier when the host no longer offers it. */
export function accessRowHeading(row: AccessTool): string {
  return row.catalog === undefined ? row.name : toolHeading(row.catalog);
}

/**
 * Whether a skill's box cannot be changed. A skill an agent cannot activate (an untrusted source,
 * say) cannot be granted, but one the file already names can be withdrawn. A name with an available
 * record is that record's row: its shadowed twin is only a report.
 */
export function skillGrantLocked(
  skill: Skill,
  skills: readonly Skill[],
  granted: boolean,
): boolean {
  if (skill.available) return false;
  return !granted || skills.some((other) => other.name === skill.name && other.available);
}

/** What one row shows of its own save (rows 39j, 39k). */
export type RowSave =
  | { readonly kind: 'saving' }
  | {
      readonly kind: 'failed';
      /** What the failure line calls the row's subject: "Issue refund", "the spend limit". */
      readonly subject: string;
      /** The words of the value the row went back to: "Always", "not allowed". */
      readonly restored: string;
      /** The fault the write failed with. */
      readonly error: unknown;
      /** Applies the change again and saves it. */
      readonly retry: () => void;
    };

/** The last change that went back, whose row says why until the next change (COR-3748). */
export interface AccessRefusal {
  /** The row's key. */
  readonly key: string;
  /** The fault its write failed with, or that of a change before it refused over a save elsewhere. */
  readonly error: unknown;
  /** Whether more than one change went back since none was in flight. */
  readonly several: boolean;
}

/** What a row says under it: its own failed save, the reason the last change went back, or both. */
export interface AccessFailure {
  readonly save: Extract<RowSave, { kind: 'failed' }> | undefined;
  readonly refusal: AccessRefusal | undefined;
}

/** What one change's write came to. */
export type SaveOutcome =
  | { readonly kind: 'saved'; readonly hash: string }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Sends one write: the definition, over the hash of the file as last read or written, and the
 * definition the table was filled with or last wrote (`filled`), which a code agent's writer
 * compares the definition with to find what the person changed. `revision` is the number beside that
 * hash, as last read or returned, and the write answers the one it made.
 */
export type AccessWriter = (
  expectedHash: string,
  definition: AgentDefinitionInput,
  filled: AgentDefinitionInput,
  revision: number | null | undefined,
) => Promise<{ readonly hash: string; readonly savedRevision?: number | null | undefined }>;

/** One change a row makes: which row it is, what to call it if it fails, and how to apply and undo it. */
export interface AccessChange {
  /** The row's key: `tool:<name>`, `skill:<name>`, `guardrail:<id>` or `spend`. */
  readonly key: string;
  readonly subject: string;
  /** The words of the value the row had before the change, which a failure puts back. */
  readonly restored: string;
  readonly apply: () => void;
  readonly undo: () => void;
  readonly onSaved?: () => void;
}

type Definition = NonNullable<AgentDetail['definition']>;

/** What a code agent's table needs beyond its definition (COR-2229). */
export interface AccessStateOptions {
  /** The tools the agent states itself, before any override, which the table offers to allow again. */
  readonly ownTools?: readonly string[];
  /**
   * The plugin that ships the agent. A plugin's agent states its tools by their own names
   * (`lookup-order`) while the catalog lists them under the plugin's (`demo:lookup-order`): the
   * table shows one row for the tool, under the catalog's name, and writes the agent's own, so a
   * save never swaps the agent's own tool for the catalog's.
   */
  readonly namespace?: string | undefined;
  /** Whether skills can be granted: `false` for an agent whose overrides carry no skills. */
  readonly skillsEditable?: boolean;
  /**
   * Whether the tools can be allowed or withdrawn. Held with the Asks: a tools override rebuilds
   * the run's toolbox with only the Asks the override states, so a change to the tools would drop
   * the approval policy the agent states itself, even with the Asks left alone.
   */
  readonly toolsEditable?: boolean;
  /**
   * Whether the Asks of its tools can be changed. An override replaces the agent's own set whole,
   * so while the agent states approvals of its own that are not yet overridden, they are held:
   * a change to one tool would drop the rest.
   */
  readonly approvalsEditable?: boolean;
  /** Whether guardrails can be turned on or off, held for the same reason as the Asks. */
  readonly guardrailsEditable?: boolean;
}

export class AgentAccessState {
  /** The hash of the file as last read or written; the next write names it. */
  hash = $state('');
  readonly rows: readonly AccessTool[];
  /** Whether a change here is saved; `false` for an agent the page cannot write. */
  readonly editable: boolean;
  /** Whether a skill can be granted or withdrawn; `false` where only the tools and guardrails are saved. */
  readonly skillsEditable: boolean;
  /** Whether a tool can be allowed or withdrawn; held while the agent's own Asks would be dropped. */
  toolsEditable = $state(false);
  /** Whether the Asks of the tools can be changed; held while the agent's own would be replaced. */
  approvalsEditable = $state(false);
  /** Whether a guardrail can be turned on or off; held while the agent's own would be replaced. */
  readonly guardrailsEditable: boolean;
  /** The skills the file defines itself, which the tab lists as granted (sweep S65). */
  readonly ownSkills: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string;
  }[];
  readonly #definition: Definition | null;
  readonly #writer: AccessWriter | undefined;
  readonly #fallbacks: ReadonlyMap<string, ToolApproval>;
  /** A plugin tool's catalog name, by the name its agent states it under (`demo:lookup-order` to `lookup-order`). */
  readonly #ownNames: ReadonlyMap<string, string>;
  /** The definition last on disk, as text, so a change a write already carried is not written again. */
  #committed = '';
  /**
   * The revision beside {@link hash}, as last read or written, which the next write names too
   * (COR-3748): `null` for an agent without one, and `undefined` where the host states none.
   */
  #revision: number | null | undefined;
  /** The hashes this state's own writes returned, so a refetch that reads one is not a change. */
  readonly #written = new Set<string>();
  /** The writes in flight or waiting, which run one at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  /** How many changes of each row wait on their write. */
  readonly #waiting = new Map<string, number>();
  /**
   * Each row's changes whose writes failed while a later change of the row still waited, oldest
   * first: undone only if the row's latest write fails too.
   */
  readonly #superseded = new Map<string, AccessChange[]>();
  #pending = $state(0);
  /** The rows changed since no change was in flight. */
  readonly #lastKeys = new Set<string>();

  /** The tools the agent may call, in the order the file lists them and then the order they were allowed. */
  tools = $state<string[]>([]);
  /** The approvals the file states. A tool absent here asks at its own default. */
  readonly approvals = new SvelteMap<string, ToolApproval>();
  /** An explicit empty approval override replaces a built-in agent's unreadable policy. */
  approvalsReplaced = $state(false);
  /** The skills the agent may activate, in the order the file lists them and then the order they were granted. */
  skills = $state<string[]>([]);
  /** The plugin guardrails the agent runs, by id, in the order the file lists them and then the order they were turned on. */
  guardrails = $state<string[]>([]);
  /** The spend limit per chat as typed, in US dollars; empty for none. */
  spendPerChat = $state('');
  /**
   * The spend limit as last applied, which every write carries and a failed save of a typed one
   * goes back to.
   */
  spendApplied = $state('');
  /** The spend limit per run as typed, in US dollars; empty for none. */
  spendPerRun = $state('');
  /** The spend limit per run as last applied, which every write carries and a failed save returns to. */
  spendRunApplied = $state('');
  /** Each row's own save, by the row's key; a row with no entry is at rest. */
  readonly saves = new SvelteMap<string, RowSave>();
  /**
   * The last change that went back, until the next change. The tab hands it on to the state it
   * fills the table with again.
   */
  refusal = $state.raw<AccessRefusal | undefined>();
  /** Whether a row shows {@link refusal} now: none does while its row is folded, filtered out or gone. */
  #refusalShown = $state(false);
  /**
   * The rows that show it. Two are here while it passes from one to the other, in either order. Not
   * reactive, because a row that stops showing it would read a reactive value as it was before.
   */
  readonly #showing = new Set<symbol>();

  private constructor(
    detail: AgentDetail,
    definition: Definition | null,
    catalog: AgentCatalog,
    writer: AccessWriter | undefined,
    options: AccessStateOptions = {},
  ) {
    this.hash = detail.hash ?? '';
    this.#revision = detail.savedRevision;
    this.#definition = definition;
    this.#writer = writer;
    this.editable = writer !== undefined && definition !== null && detail.hash !== null;
    this.skillsEditable = this.editable && options.skillsEditable !== false;
    this.toolsEditable = this.editable && options.toolsEditable !== false;
    this.approvalsEditable = this.editable && options.approvalsEditable !== false;
    this.guardrailsEditable = this.editable && options.guardrailsEditable !== false;
    const listed = definition?.tools ?? detail.codeDefinition?.tools ?? [];
    const offered = new Set(catalog.tools.map((tool) => tool.name));
    // A code agent's own tools the host no longer offers are listed too, so a tool a person took
    // away can be allowed again.
    const stated = [...new Set([...listed, ...(options.ownTools ?? [])])];
    // A plugin's agent states a tool by its own name while the catalog lists it under the plugin's:
    // one row, under the catalog's name, that reads and writes the agent's own.
    const namespace = options.namespace;
    const ownNames = new Map<string, string>();
    if (namespace !== undefined && namespace !== '') {
      for (const tool of stated) {
        const qualified = `${namespace}:${tool}`;
        if (!offered.has(tool) && offered.has(qualified)) ownNames.set(qualified, tool);
      }
    }
    this.#ownNames = ownNames;
    const aliased = new Set(ownNames.values());
    this.rows = [
      ...catalog.tools.map((tool) => ({
        name: tool.name,
        catalog: tool,
        fallback: defaultAsks(tool),
      })),
      ...stated
        .filter((tool) => !offered.has(tool) && !aliased.has(tool))
        .map((tool) => ({ name: tool, catalog: undefined, fallback: DEFAULT_APPROVAL })),
    ];
    this.#fallbacks = new Map(this.rows.map((row) => [row.name, row.fallback]));
    this.ownSkills = (definition?.card ?? detail.codeDefinition?.card ?? []).map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
    }));
    this.tools = [...listed];
    for (const [tool, approval] of Object.entries(definition?.approvals ?? {})) {
      this.approvals.set(tool, approval);
    }
    this.approvalsReplaced =
      options.ownTools !== undefined && definition?.approvals != null && this.approvals.size === 0;
    this.skills = [...(definition?.skills ?? detail.codeDefinition?.skills ?? [])];
    this.guardrails = (definition?.guardrails ?? []).map(guardrailEntryId);
    const chat = definition?.limits.cost?.chat;
    this.spendPerChat = chat === undefined ? '' : String(chat);
    this.spendApplied = this.spendPerChat;
    const run = definition?.limits.cost?.run;
    this.spendPerRun = run === undefined ? '' : String(run);
    this.spendRunApplied = this.spendPerRun;
    if (detail.hash !== null) this.#written.add(detail.hash);
    if (definition !== null) this.#committed = JSON.stringify(this.toDefinition());
  }

  /**
   * The state for an agent as the Bureau shows it, or `undefined` for an agent file that does not
   * load. With a `writer` and a file to write, each change saves; without one the state is
   * read-only.
   */
  static from(
    detail: AgentDetail,
    catalog: AgentCatalog,
    writer?: AccessWriter,
    options?: AccessStateOptions,
  ): AgentAccessState | undefined {
    if (detail.source === 'file') {
      if (detail.definition === null) return undefined;
      return new AgentAccessState(
        detail,
        detail.definition,
        catalog,
        detail.hash === null ? undefined : writer,
        options,
      );
    }
    // An agent in code states its own tools; one a disabled plugin ships states none the page can
    // read (row 39n), so its table shows every tool off.
    return new AgentAccessState(detail, null, catalog, undefined);
  }

  /** The name the agent's definition states the row's tool under: its own for a plugin tool, else the row's. */
  #writtenName(name: string): string {
    return this.tools.includes(name) ? name : (this.#ownNames.get(name) ?? name);
  }

  /** Whether the agent may call the tool, under either name a plugin's tool is stated by. */
  isAllowed(name: string): boolean {
    const own = this.#ownNames.get(name);
    return this.tools.includes(name) || (own !== undefined && this.tools.includes(own));
  }

  /**
   * Allows or withdraws one tool. A tool a plugin's agent states itself is allowed under its own
   * name, and withdrawn under either. A withdrawn tool's approval stays in the state and is left
   * out of the write.
   */
  setAllowed(name: string, allowed: boolean): void {
    if (allowed) {
      if (!this.isAllowed(name)) this.tools = [...this.tools, this.#ownNames.get(name) ?? name];
      return;
    }
    const own = this.#ownNames.get(name);
    this.tools = this.tools.filter((tool) => tool !== name && tool !== own);
  }

  /** Whether the agent may activate the skill. */
  isGranted(name: string): boolean {
    return this.skills.includes(name);
  }

  /** Grants or withdraws one skill. */
  setGranted(name: string, granted: boolean): void {
    if (granted) {
      if (!this.skills.includes(name)) this.skills = [...this.skills, name];
      return;
    }
    this.skills = this.skills.filter((skill) => skill !== name);
  }

  /** Whether the agent runs the plugin guardrail. */
  hasGuardrail(id: string): boolean {
    return this.guardrails.includes(id);
  }

  /** Turns one plugin guardrail on or off. */
  setGuardrail(id: string, on: boolean): void {
    if (on) {
      if (!this.guardrails.includes(id)) this.guardrails = [...this.guardrails, id];
      return;
    }
    this.guardrails = this.guardrails.filter((entry) => entry !== id);
  }

  /** The Asks level a tool has when the file says nothing about it. */
  fallbackOf(name: string): ToolApproval {
    return this.#fallbacks.get(name) ?? DEFAULT_APPROVAL;
  }

  /** When the tool asks first: the file's statement, or the tool's own default. */
  approvalOf(name: string): ToolApproval {
    return (
      this.approvals.get(this.#writtenName(name)) ??
      this.approvals.get(name) ??
      this.fallbackOf(name)
    );
  }

  /**
   * Sets when the tool asks first. A file that says nothing runs the tool `on-changes`, so only
   * that level, on a tool whose default it is, is left out of the write. Every other level is
   * written, the tool's shown default included: a dangerous tool shown at Always asks on every
   * call either way, but only a written `always` is never skipped by a chat's Allow all or by a
   * tool allowed for the rest of a chat.
   */
  setApproval(name: string, approval: ToolApproval): void {
    const stated = this.#writtenName(name);
    if (approval === DEFAULT_APPROVAL && this.fallbackOf(name) === DEFAULT_APPROVAL) {
      this.approvals.delete(stated);
      this.approvals.delete(name);
    } else {
      this.approvals.delete(name);
      this.approvals.set(stated, approval);
    }
  }

  /** Prepares this tab’s explicit policy while the existing one still controls editing. */
  replaceApprovals(): void {
    this.approvals.clear();
    this.approvalsReplaced = true;
  }

  /** How many rows the tools table has: the one total the toolbar's count is out of (row 38l). */
  get totalCount(): number {
    return this.rows.length;
  }

  /** How many tools are allowed. */
  get allowedCount(): number {
    return this.allowedAmong(this.rows);
  }

  /** How many of `rows` are allowed: a group header's count. */
  allowedAmong(rows: readonly AccessTool[]): number {
    return rows.filter((row) => this.isAllowed(row.name)).length;
  }

  /** The spend limit as typed: no limit (`null`), an amount, or `undefined` when it is not one the Bureau takes. */
  get spendLimit(): number | null | undefined {
    return parseLimit(this.spendPerChat, false, LIMIT_BOUNDS.spendUsd);
  }

  /** The per-run spend limit as typed: no limit (`null`), an amount, or `undefined` when invalid. */
  get spendRunLimit(): number | null | undefined {
    return parseLimit(this.spendPerRun, false, LIMIT_BOUNDS.spendUsd);
  }

  /** Whether a write is in flight or waiting. */
  get busy(): boolean {
    return this.#pending > 0;
  }

  /**
   * Whether a change waits behind the write in flight. It names the hash that write returns, so it
   * can't be sent before the answer, and a page left now never sends it.
   */
  get waitsToSend(): boolean {
    return this.#pending > 1;
  }

  /**
   * Whether `hash` is the one this state was filled from or one its own writes returned, so a
   * refetch that answers with it, even one older than the last write, is not a change on disk.
   */
  wrote(hash: string): boolean {
    return this.#written.has(hash);
  }

  /**
   * Whether the agent as `loaded` was saved by somebody else since this state was filled or last
   * wrote, so the table is filled again. Its revision says so where both have one: a later one is a
   * newer state, also when its content is one this state once wrote, and an earlier one is an older
   * read. Without them the hashes do. A newer revision of the same content is taken over here, as
   * there is nothing to fill again.
   */
  isBehind(loaded: Pick<AgentDetail, 'hash' | 'savedRevision'>): boolean {
    const { savedRevision: revision } = loaded;
    const hash = loaded.hash ?? '';
    const newer =
      typeof revision === 'number' && typeof this.#revision === 'number'
        ? revision > this.#revision
        : undefined;
    if (hash !== this.hash) return newer ?? !this.wrote(hash);
    if (newer !== false) this.#revision = revision;
    return false;
  }

  /** Resolves once no change is in flight or waiting, those made meanwhile included. */
  async idle(): Promise<void> {
    while (this.busy) await this.#queue;
  }

  /**
   * Whether a change failed, and still says so, among those made since none was in flight: what the
   * page was waiting for didn't all arrive.
   */
  get lastChangesFailed(): boolean {
    return [...this.#lastKeys].some((key) => this.saves.get(key)?.kind === 'failed');
  }

  /**
   * What the row with `key` says under it. A change refused because the agent was saved somewhere
   * else can't be tried again over the state that replaced it, so only the last one says anything.
   */
  failureOf(key: string): AccessFailure | undefined {
    const row = this.saves.get(key);
    const save =
      row?.kind === 'failed' && agentFaultOf(row.error).kind !== 'stale' ? row : undefined;
    const refusal = this.refusal?.key === key ? this.refusal : undefined;
    return save === undefined && refusal === undefined ? undefined : { save, refusal };
  }

  /** Told by the row that shows {@link refusal}; call what it returns when the row no longer does. */
  showRefusal(): () => void {
    const row = Symbol('row');
    this.#showing.add(row);
    this.#refusalShown = true;
    return () => {
      this.#showing.delete(row);
      this.#refusalShown = this.#showing.size > 0;
    };
  }

  /** What the last change that went back says when no row shows it. */
  get failureElsewhere(): AccessFailure | undefined {
    if (this.refusal === undefined || this.#refusalShown) return undefined;
    return this.failureOf(this.refusal.key);
  }

  /**
   * Applies one change and saves it at once, after any write already waiting. The row reads
   * `saving` until its write answers, and `failed`, with its change undone, when it fails and no
   * later change of the row waits. The promise never rejects: it resolves with what the write came
   * to.
   */
  change(change: AccessChange): Promise<SaveOutcome> {
    change.apply();
    if (!this.editable) return Promise.resolve({ kind: 'unchanged' });
    this.refusal = undefined;
    if (!this.busy) this.#lastKeys.clear();
    this.#lastKeys.add(change.key);
    this.saves.set(change.key, { kind: 'saving' });
    this.#waiting.set(change.key, (this.#waiting.get(change.key) ?? 0) + 1);
    this.#pending += 1;
    const run = this.#queue.then(() => this.#save(change));
    this.#queue = run;
    return run;
  }

  async #save(change: AccessChange): Promise<SaveOutcome> {
    try {
      const writer = this.#writer;
      const definition = this.toDefinition();
      const text = JSON.stringify(definition);
      if (writer === undefined || text === this.#committed) {
        this.#settle(change.key);
        return { kind: 'unchanged' };
      }
      try {
        // `#committed` is the definition last on disk as text, so it is a copy no later change reaches.
        const filled: AgentDefinitionInput = JSON.parse(this.#committed);
        const result = await writer(this.hash, definition, filled, this.#revision);
        this.hash = result.hash;
        this.#revision = result.savedRevision;
        this.#written.add(result.hash);
        this.#committed = text;
        this.#settle(change.key);
        change.onSaved?.();
        return { kind: 'saved', hash: result.hash };
      } catch (error) {
        this.#fail(change, error);
        return { kind: 'failed', error };
      }
    } finally {
      this.#pending -= 1;
    }
  }

  /**
   * A change's write failed. While a later change of the same row waits, the row keeps that later
   * value and the failed change is set aside. Otherwise the change is undone, then the row's
   * set-aside changes newest first, so the row goes back to what it was before the first of them,
   * and the row is marked `failed`, saying that value. Its retry sets those changes aside again, so
   * a retry that fails too goes back to the same value.
   */
  #fail(change: AccessChange, error: unknown): void {
    const { key } = change;
    const earlier = this.#superseded.get(key) ?? [];
    if ((this.#waiting.get(key) ?? 1) > 1) {
      this.#superseded.set(key, [...earlier, change]);
      this.#settle(key);
      return;
    }
    this.#settle(key);
    change.undo();
    for (const undone of [...earlier].reverse()) undone.undo();
    this.saves.set(key, {
      kind: 'failed',
      subject: change.subject,
      restored: earlier[0]?.restored ?? change.restored,
      error,
      retry: () => {
        if (earlier.length > 0) this.#superseded.set(key, earlier);
        void this.change(change);
      },
    });
    const wentBack = [...this.#lastKeys]
      .map((last) => this.saves.get(last))
      .filter((save) => save?.kind === 'failed');
    // A save elsewhere is why the table is filled again, so it is the reason once it refused one.
    const elsewhere = wentBack.find((save) => agentFaultOf(save.error).kind === 'stale');
    this.refusal = { key, error: elsewhere?.error ?? error, several: wentBack.length > 1 };
  }

  /**
   * One of a row's waiting changes has its answer: the row is at rest once none waits, and the
   * changes it set aside are dropped, because its latest write saved or had nothing to save.
   */
  #settle(key: string): void {
    const left = (this.#waiting.get(key) ?? 1) - 1;
    if (left > 0) {
      this.#waiting.set(key, left);
      return;
    }
    this.#waiting.delete(key);
    this.#superseded.delete(key);
    this.saves.delete(key);
  }

  /** The approvals of the tools still allowed, or `null` when none is left to state. */
  #approvalsToWrite(): Record<string, ToolApproval> | null {
    const kept = [...this.approvals].filter(([tool]) => this.tools.includes(tool));
    return kept.length === 0 ? (this.approvalsReplaced ? {} : null) : Object.fromEntries(kept);
  }

  /**
   * The spend limits to write. A chat limit sits on a run limit in the file, so one set where the
   * file has no run limit writes the run limit at the same amount, which a run inside that chat can
   * never pass anyway. Clearing the chat limit keeps the file's run limit; clearing an unlimited
   * chat and its run limit removes the whole cost record, warnings included.
   *
   * The chat limit is the one last applied, never the field's text, which may hold an amount the
   * Bureau would refuse; an applied text the tab cannot read keeps the file's own chat limit.
   */
  #costToWrite(file: Definition): Exclude<AgentLimitsInput['cost'], undefined> {
    const kept = file.limits.cost;
    const warn = kept?.warn === undefined ? {} : { warn: kept.warn };
    const appliedChat = parseLimit(this.spendApplied, false, LIMIT_BOUNDS.spendUsd);
    const chat = appliedChat === undefined ? (kept?.chat ?? null) : appliedChat;
    const appliedRun = parseLimit(this.spendRunApplied, false, LIMIT_BOUNDS.spendUsd);
    const run = appliedRun === undefined ? (kept?.run ?? null) : appliedRun;
    if (chat === null && run === null) return null;
    if (chat === null) return { run: run ?? kept?.run ?? 0, ...warn };
    return { run: run ?? kept?.run ?? chat, chat, ...warn };
  }

  /** The definition to write: the file's own, with the access this tab edits. */
  toDefinition(): AgentDefinitionInput {
    const file = this.#definition;
    if (file === null) throw new TypeError('An agent with no file has no definition to write.');
    return {
      name: file.name,
      description: file.description,
      model: file.model,
      ...workerOf(file, file.model),
      ...(file.models === null ? {} : { models: file.models }),
      tools: this.tools,
      card: file.card,
      skills: file.skills === null && this.skills.length === 0 ? null : this.skills,
      a2a: file.a2a,
      guardrails:
        this.guardrails.length === 0 ? null : guardrailEntriesFor(this.guardrails, file.guardrails),
      limits: { cost: this.#costToWrite(file) },
      approvals: this.#approvalsToWrite(),
      instructions: file.instructions,
    };
  }
}
