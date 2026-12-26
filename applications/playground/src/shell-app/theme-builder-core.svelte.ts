/**
 * The draft controller's core (COR-490, COR-261): the active theme's committed state, the
 * path from an edit to the preview, history, reset, and local autosave. An edit is validated
 * by the token runtime before it commits, so an invalid value never reaches history, storage
 * or the preview; the last-valid revision's map for the active context is what the preview
 * renders. Library operations and cross-tab handling extend this in `theme-builder-controller`.
 */

import {
  updateToShippedBase,
  withoutChanges,
  type BaseUpdateNotice,
  type UnfitChange,
} from './theme-base-update.ts';
import { isShippedBase } from './theme-builder-base.ts';
import { catalogueRowByPath } from './theme-builder-catalogue.ts';
import type { ThemeBuilderPersistence } from './theme-builder-persistence.svelte.ts';
import {
  EvaluationGate,
  type ThemeEvaluation,
  type ThemeEvaluator,
} from './theme-draft-evaluation.ts';
import { withoutStaleInput } from './theme-draft-stale-input.ts';
import {
  contextId,
  editableState,
  isDirty,
  previewIsStale,
  type EditableState,
  type InputBufferEntry,
  type ThemeContextId,
  type ThemeDraft,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import {
  applyEdit,
  clearInput,
  commitInput,
  commitState,
  landApplied,
  markSaved,
  resetState,
  restoreState,
  setInput,
  type DraftEdit,
  type ResetScope,
} from './theme-draft.ts';
import { createEnvelope } from './theme-envelope.ts';
import {
  beginGesture,
  canRedo,
  canUndo,
  commitTransaction,
  currentState,
  dismissLimitNotice,
  endGesture,
  gestureAfter,
  redo,
  redoLabel,
  undo,
  undoLabel,
  type ThemeHistory,
  type TransactionKind,
} from './theme-history.ts';
import type { ThemeEntry, ThemeLibrary } from './theme-library.ts';
import { emptyLibrary } from './theme-library.ts';
import { jsonEquals, overriddenPaths, removeNode } from './theme-override-tree.ts';
import type { ThemePreviewContext } from './theme-preview-message.ts';
import { saveIndicator } from './theme-save-status.ts';
import { shippedSeed } from './theme-shipped-seed.ts';
import { authoredValueOf, followsFormula } from './theme-token-edit.ts';
import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

export type Rejection = { message: string; path: string | null };
export type CommitOutcome =
  { ok: true; changed: boolean } | { ok: false; message: string; path: string | null };
export type ConflictState = { id: string; message: string };

export type ControllerDeps = {
  workbench: ThemeWorkbenchState;
  evaluator: ThemeEvaluator;
  /** `null` runs the builder in memory only. */
  persistence: ThemeBuilderPersistence | null;
};

/**
 * Whether a transaction replaces the theme rather than editing tokens: an import, a ready-made
 * theme, or a reset of the whole theme or one color mode. Read from the label history stores,
 * so it holds after a reload too.
 */
function isWholeTheme(kind: TransactionKind, label: string): boolean {
  return (
    kind === 'import' ||
    label.startsWith('Start from ') ||
    /^Reset (theme|light mode|dark mode)$/.test(label)
  );
}

/**
 * An override that only restates the value the token has without it is no change: it becomes a
 * removal, so the token never reads as changed. An override carrying more than a value stays, and
 * so does one over a formula, whose removal would bring the formula back.
 */
function withoutRestatedValue(envelope: ThemeEnvelope, edit: DraftEdit): DraftEdit {
  if (edit.kind !== 'set-override') return edit;
  const { scope, path, node } = edit;
  if (scope !== 'shared' && scope !== 'light' && scope !== 'dark') return edit;
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return edit;
  if (Object.keys(node).some((key) => key !== '$type' && key !== '$value')) return edit;
  const without = {
    ...envelope,
    overrides: { ...envelope.overrides, [scope]: removeNode(envelope.overrides[scope], path) },
  };
  const modes = scope === 'shared' ? (['light', 'dark'] as const) : [scope];
  const restated = modes.every((colorMode) => {
    const context = { colorMode, motion: 'default' } as const;
    return (
      !followsFormula(without, context, path) &&
      jsonEquals(authoredValueOf(without, context, path), node['$value'])
    );
  });
  return restated ? { kind: 'remove-override', scope, path } : edit;
}

/** A history label as it reads after "Undo": "Undo starting from Paperback". */
export function historyPhrase(label: string): string {
  return label.replace(/^Start from /, 'starting from ');
}

const SAVE_DEBOUNCE_MS = 300;
/** What an evaluation a newer request replaced reports; the newer request answers instead. */
const SUPERSEDED = 'Superseded by a newer edit.';

/** What an evaluation reads besides the base: two envelopes equal here evaluate the same. */
const evaluatedState = (envelope: ThemeEnvelope): string =>
  JSON.stringify([envelope.overrides, envelope.cssOverrides]);

export class ThemeBuilderCore {
  library = $state.raw<ThemeLibrary>(emptyLibrary());
  ready = $state(false);
  /** The text for the builder's polite live region. */
  announcement = $state('');
  /**
   * The last undo, redo, reset or palette, for the app bar to show for a moment: those change
   * values the author may not be looking at. `serial` tells two identical messages apart.
   */
  historyNotice = $state.raw<{ text: string; serial: number } | null>(null);
  /** The last rejected commit's reason, shown at the field that caused it. */
  rejection = $state.raw<Rejection | null>(null);
  /** Active-context CSS values of the last-valid revision, by CSS property. */
  draftValues = $state.raw<ReadonlyMap<string, string>>(new Map());
  /** Active-context CSS values of the shipped base, by CSS property. */
  shippedValues = $state.raw<ReadonlyMap<string, string>>(new Map());
  /** Why the last-valid revision could not be evaluated (a stored draft the runtime rejects). */
  evaluationError = $state.raw<string | null>(null);
  conflict = $state.raw<ConflictState | null>(null);
  /** What happened to an older theme when it opened, until it is dismissed. */
  baseNotice = $state.raw<BaseUpdateNotice | null>(null);

  protected readonly workbench: ThemeWorkbenchState;
  protected readonly evaluator: ThemeEvaluator;
  readonly persistence: ThemeBuilderPersistence | null;
  protected readonly gate = new EvaluationGate();
  protected stopped = false;
  readonly #shipped = new WeakMap<object, ThemeEnvelope>();
  #commitQueue: Promise<unknown> = Promise.resolve();
  #committing = 0;
  #liveRequest = 0;
  /** The last typed value's evaluation, for the commit that applies the same state to reuse. */
  #previewed: {
    base: ThemeEnvelope['base'];
    context: ThemeContextId;
    state: string;
    evaluation: Promise<ThemeEvaluation>;
  } | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: ControllerDeps) {
    this.workbench = deps.workbench;
    this.evaluator = deps.evaluator;
    this.persistence = deps.persistence;
    // Cinder's values are built into the page; the evaluator's own answer replaces them.
    this.shippedValues = shippedSeed(deps.workbench.context);
  }

  /** The evaluator this builder renders and checks with, for work that measures a candidate. */
  get themeEvaluator(): ThemeEvaluator {
    return this.evaluator;
  }

  get active(): ThemeEntry | null {
    const id = this.library.activeId;
    return id === null ? null : (this.library.entries[id] ?? null);
  }

  get draft(): ThemeDraft | null {
    return this.active?.draft ?? null;
  }

  get history(): ThemeHistory | null {
    return this.active?.history ?? null;
  }

  get canUndo(): boolean {
    return this.history !== null && canUndo(this.history);
  }

  get canRedo(): boolean {
    return this.history !== null && canRedo(this.history);
  }

  get undoLabel(): string | null {
    return this.history === null ? null : undoLabel(this.history);
  }

  get redoLabel(): string | null {
    return this.history === null ? null : redoLabel(this.history);
  }

  /** True while partial input diverges from the committed revision the preview renders. */
  get previewIsStale(): boolean {
    return this.draft !== null && previewIsStale(this.draft);
  }

  /** Token paths with an override in the draft, for the Changed filter. */
  get changedPaths(): ReadonlySet<string> {
    const envelope = this.draft?.envelope;
    return envelope === undefined ? new Set() : overriddenPaths(envelope);
  }

  /**
   * The open theme's changes that keep it on an older Cinder, or null when nothing does. Until they
   * go, it cannot be exported or given a palette: its hover and pressed colors would stand still.
   */
  get unfitChanges(): readonly UnfitChange[] | null {
    const notice = this.baseNotice;
    return notice?.kind === 'blocked' && notice.themeId === this.library.activeId
      ? notice.changes
      : null;
  }

  /** What an editor says for a value of the theme that Cinder has not worked out. */
  get missingValue(): string {
    return this.unfitChanges === null ? 'Not evaluated yet' : 'Shown after the update';
  }

  /** Token paths the author locked; presets and the foundation editors leave them alone. */
  get lockedPaths(): ReadonlySet<string> {
    return new Set(this.draft?.envelope.locked ?? []);
  }

  /** Lock or unlock one token as an undoable transaction. */
  setLocked(path: string, locked: boolean): Promise<CommitOutcome> {
    const name = this.nameOf(path);
    return this.commit({
      kind: 'edit',
      label: `${locked ? 'Lock' : 'Unlock'} ${name}`,
      edit: { kind: 'set-locked', path, locked },
    });
  }

  protected setEntry(entry: ThemeEntry): void {
    const id = entry.draft.envelope.id;
    this.library = { ...this.library, entries: { ...this.library.entries, [id]: entry } };
  }

  /** Mirror the active draft's persistence state into the toolbar. */
  protected syncStatus(): void {
    const draft = this.draft;
    if (draft === null) return;
    this.workbench.themeName = draft.envelope.name;
    this.workbench.previewIsLastValid = previewIsStale(draft);
    this.workbench.typedValueInvalid = Object.values(draft.inputBuffer).some(
      (entry) => entry.error !== null,
    );
    this.workbench.setPersistence(
      saveIndicator(draft, this.persistence?.failure ?? null, this.#committing > 0),
    );
  }

  // --- evaluation and the preview ---------------------------------------------------

  protected get context(): ThemeContextId {
    return contextId(this.workbench.context);
  }

  /**
   * The evaluator for `envelope` in `context`: the typed value's preview when it evaluated the
   * same state, otherwise the real one. Evaluation depends only on the base, the overrides and
   * the context, so Apply right after typing takes the preview's answer, finished or still in
   * flight, instead of queueing a second evaluation of the same state behind it.
   */
  #reusingPreview(envelope: ThemeEnvelope, context: ThemeContextId): ThemeEvaluator {
    const previewed = this.#previewed;
    if (
      previewed === null ||
      previewed.base !== envelope.base ||
      previewed.context !== context ||
      previewed.state !== evaluatedState(envelope)
    ) {
      return this.evaluator;
    }
    return {
      evaluate: (_source, revision, requested) =>
        previewed.evaluation.then((evaluation) => ({
          ...evaluation,
          revision,
          context: requested,
        })),
    };
  }

  async #valuesFor(
    envelope: ThemeEnvelope,
    revision: number,
    context: ThemePreviewContext,
  ): Promise<
    | { ok: true; map: Map<string, string>; list: Array<{ name: string; value: string }> }
    | { ok: false; message: string; path: string | null }
  > {
    const id = contextId(context);
    const result = await this.gate.request(
      this.#reusingPreview(envelope, id),
      envelope.id,
      envelope,
      revision,
      id,
    );
    if (result === null) return { ok: false, message: SUPERSEDED, path: null };
    if (!result.ok) {
      const first = result.diagnostics[0];
      return {
        ok: false,
        message: first?.message ?? 'The theme is invalid.',
        path: first?.path ?? null,
      };
    }
    const list = result.properties.map(({ name, value }) => ({ name, value }));
    return { ok: true, map: new Map(list.map(({ name, value }) => [name, value])), list };
  }

  /** Render the committed revision of `entry` for the active context. */
  /** Paint a draft; returns the preview revision it painted, or null when nothing was painted. */
  protected async render(entry: ThemeEntry | null = this.active): Promise<number | null> {
    if (entry === null || this.stopped) return null;
    const { envelope, revision } = entry.draft;
    // The shipped values do not depend on this render's request, which a quick first edit can
    // supersede; started here, the inspector's Shipped line never waits on it.
    void this.#renderShipped(envelope);
    const values = await this.#valuesFor(envelope, revision, this.workbench.context);
    if (this.active !== entry && this.active?.draft.envelope.id !== envelope.id) return null;
    if (!values.ok) {
      if (values.path !== null || values.message !== SUPERSEDED) {
        this.evaluationError = values.message;
      } else {
        // A preview that superseded this render paints the frame, but it is not the draft: the
        // catalogue and the inspector still need the committed revision's values.
        void this.#loadDraftValues(entry);
      }
      return null;
    }
    this.evaluationError = null;
    this.draftValues = values.map;
    this.workbench.setProperties(values.list);
    // A render puts a stored theme on screen (opening, switching, ending a preview): no edit.
    this.workbench.restoredRevision = this.workbench.revision;
    this.workbench.proposalPreview = false;
    this.workbench.livePreview = false;
    const painted = this.workbench.revision;
    this.syncStatus();
    return painted;
  }

  /**
   * The committed revision's values, evaluated outside the preview gate so nothing painted
   * supersedes them. They land only while that revision is still the active draft.
   */
  async #loadDraftValues(entry: ThemeEntry): Promise<void> {
    const { envelope, revision } = entry.draft;
    const context = this.workbench.context;
    const result = await this.#reusingPreview(envelope, contextId(context))
      .evaluate(envelope, revision, contextId(context))
      .catch((error) => {
        if (this.stopped) return null;
        throw error;
      });
    if (this.stopped || result === null || !result.ok) return;
    const active = this.active?.draft;
    if (active?.envelope.id !== envelope.id || active.revision !== revision) return;
    if (contextId(this.workbench.context) !== contextId(context)) return;
    this.draftValues = new Map(result.properties.map(({ name, value }) => [name, value]));
  }

  async #renderShipped(envelope: ThemeEnvelope): Promise<void> {
    const context = this.workbench.context;
    let base = this.#shipped.get(envelope.base);
    if (base === undefined) {
      base = createEnvelope('shipped', 'Cinder default', envelope.base);
      this.#shipped.set(envelope.base, base);
    }
    const result = await this.evaluator.evaluate(base, 0, contextId(context)).catch((error) => {
      if (this.stopped) return null;
      throw error;
    });
    if (this.stopped || result === null) return;
    if (!result.ok) return;
    if (contextId(this.workbench.context) !== contextId(context)) return;
    this.shippedValues = new Map(result.properties.map(({ name, value }) => [name, value]));
  }

  /** A context switch renders the draft's map for the new context in one preview revision. */
  async switchContext(context: ThemePreviewContext): Promise<void> {
    const entry = this.active;
    if (entry === null) {
      this.workbench.applyContext(context, []);
      return;
    }
    const values = await this.#valuesFor(entry.draft.envelope, entry.draft.revision, context);
    if (!values.ok) {
      // A superseded request is answered by the newer one; a real failure ends the request.
      if (values.path !== null || values.message !== SUPERSEDED) {
        this.workbench.dropPendingContext(context);
      }
      return;
    }
    this.draftValues = values.map;
    this.workbench.proposalPreview = false;
    this.workbench.livePreview = false;
    this.workbench.applyContext(context, values.list);
    this.announcement = `${context.colorMode} color mode, ${context.motion} motion`;
    void this.#renderShipped(entry.draft.envelope);
  }

  /**
   * Show an uncommitted editable state in the active context without committing it (a palette
   * proposal). `null` returns the preview to the committed revision. It never changes the
   * draft, history or storage; a real commit or a context switch ends it.
   */
  async previewState(state: EditableState | null): Promise<boolean> {
    const entry = this.active;
    if (entry === null) return false;
    if (state === null) {
      await this.render(entry);
      return true;
    }
    const { draft } = entry;
    const envelope = {
      ...draft.envelope,
      overrides: state.overrides,
      cssOverrides: state.cssOverrides,
    };
    const context = contextId(this.workbench.context);
    const evaluation = this.#reusingPreview(envelope, context).evaluate(
      envelope,
      draft.revision,
      context,
    );
    // Apply uses the same validated proposal, even while its evaluation is still in flight.
    evaluation.catch(() => undefined);
    this.#previewed = { base: envelope.base, context, state: evaluatedState(envelope), evaluation };
    const values = await this.#valuesFor(envelope, draft.revision, this.workbench.context);
    if (!values.ok) return false;
    this.workbench.setProperties(values.list);
    this.workbench.proposalPreview = true;
    this.workbench.livePreview = false;
    return true;
  }

  /**
   * Paint a typed value that is not applied yet (owner decision, 2026-12-15: the preview follows
   * typing, Apply commits). The edit is evaluated against the draft and shown in the active
   * context, together with every token drawn from it, without touching the draft, history or
   * storage. `null` returns the preview to the committed revision. A commit, a context switch or
   * a newer request supersedes it through the evaluation gate, so a late answer never paints
   * over a newer state.
   */
  async previewEdit(edit: DraftEdit | null): Promise<boolean> {
    // Numbers each call, so a typed value still being evaluated when the field is cleared never
    // paints after the clear: a clear made before that answer lands sees no preview to undo.
    const request = ++this.#liveRequest;
    const entry = this.active;
    if (entry === null) return false;
    if (edit === null) {
      if (!this.workbench.livePreview) return true;
      await this.render(entry);
      return true;
    }
    const candidate = applyEdit(entry.draft, edit);
    if (!candidate.ok) return false;
    const { envelope } = candidate.draft;
    const context = contextId(this.workbench.context);
    const evaluation = this.evaluator.evaluate(envelope, entry.draft.revision, context);
    // A failure is reported by the request below; this copy only waits for a commit to reuse.
    evaluation.catch(() => undefined);
    this.#previewed = { base: envelope.base, context, state: evaluatedState(envelope), evaluation };
    const values = await this.#valuesFor(envelope, entry.draft.revision, this.workbench.context);
    // A save replaces the active entry object, so the theme is compared by id, as render does.
    if (!values.ok || request !== this.#liveRequest) return false;
    if (this.active?.draft.envelope.id !== entry.draft.envelope.id) return false;
    this.workbench.setProperties(values.list);
    this.workbench.livePreview = true;
    return true;
  }

  // --- commits ------------------------------------------------------------------------

  /** Run transactions one at a time; the status reads unsaved while any of them is waiting. */
  #serialized<T>(work: () => Promise<T>): Promise<T> {
    this.#committing += 1;
    this.syncStatus();
    const run = this.#commitQueue.then(work).finally(() => {
      this.#committing -= 1;
      this.syncStatus();
    });
    this.#commitQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Validate and commit one transaction. `edit` builds the next editable state from the
   * current draft; the runtime evaluates the candidate before anything changes, so a
   * rejected edit leaves draft, history, storage and preview exactly as they were.
   */
  commit(spec: {
    kind: TransactionKind;
    label: string;
    edit?: DraftEdit;
    state?: EditableState;
    inputKey?: string;
    isCurrent?: () => boolean;
  }): Promise<CommitOutcome> {
    return this.#serialized(async () => {
      if (spec.isCurrent?.() === false) return { ok: false, message: SUPERSEDED, path: null };
      const entry = this.active;
      if (entry === null) return { ok: false, message: 'No theme is open.', path: null };
      const { draft } = entry;
      let result;
      if (spec.edit !== undefined) {
        const edit = withoutRestatedValue(draft.envelope, spec.edit);
        result =
          spec.inputKey === undefined
            ? applyEdit(draft, edit)
            : commitInput(draft, spec.inputKey, edit);
      } else if (spec.state !== undefined) result = commitState(draft, spec.state);
      else return { ok: false, message: 'Nothing to commit.', path: null };
      if (!result.ok) {
        const message = `The theme exceeds the ${result.violations[0]?.code ?? 'data'} limit.`;
        this.rejection = { message, path: null };
        return { ok: false, message, path: null };
      }
      if (!result.changed) {
        if (spec.inputKey !== undefined)
          this.#replaceDraft(entry, clearInput(draft, spec.inputKey));
        return { ok: true, changed: false };
      }
      const history = commitTransaction(
        entry.history,
        spec.kind,
        spec.label,
        editableState(result.draft.envelope),
      );
      return this.#install(entry, result.draft, history, spec.label, {
        ...(spec.isCurrent === undefined ? {} : { isCurrent: spec.isCurrent }),
        wholeTheme: isWholeTheme(spec.kind, spec.label),
      });
    });
  }

  async #install(
    entry: ThemeEntry,
    draft: ThemeDraft,
    history: ThemeHistory,
    label: string,
    options: { isCurrent?: () => boolean; wholeTheme: boolean },
  ): Promise<CommitOutcome> {
    const { isCurrent, wholeTheme } = options;
    // Check the edit in the context the preview is heading to. A context switch made while the
    // check runs supersedes its request; the edit is still valid, so check it again in the
    // context now requested rather than dropping it. A theme switch ends the commit.
    let context = this.workbench.requestedContext;
    let values = await this.#valuesFor(draft.envelope, draft.revision, context);
    while (
      !values.ok &&
      values.path === null &&
      values.message === SUPERSEDED &&
      !this.stopped &&
      this.active?.draft.envelope.id === entry.draft.envelope.id
    ) {
      if (isCurrent?.() === false) break;
      context = this.workbench.requestedContext;
      values = await this.#valuesFor(draft.envelope, draft.revision, context);
    }
    if (isCurrent?.() === false) return { ok: false, message: SUPERSEDED, path: null };
    if (!values.ok) {
      this.rejection = { message: values.message, path: values.path };
      return { ok: false, message: values.message, path: values.path };
    }
    const current = this.library.entries[draft.envelope.id];
    if (current === undefined) return { ok: false, message: SUPERSEDED, path: null };
    this.rejection = null;
    this.evaluationError = null;
    // A draft typed against a value this transaction changed would resurface with Apply lit
    // and overwrite the new value, so it goes with the change. One typed since Apply was
    // pressed is newer than the change, so it stays.
    const applied = withoutStaleInput(entry.draft.envelope, draft);
    this.setEntry({
      ...current,
      draft: landApplied(entry.draft, applied, current.draft),
      history: { ...history, gesture: gestureAfter(entry.history, history, current.history) },
    });
    this.draftValues = values.map;
    // Landing the context with the map completes a switch whose own request this one superseded.
    const switched = contextId(context) !== contextId(this.workbench.context);
    this.workbench.applyContext(context, values.list);
    if (wholeTheme) this.workbench.restoredRevision = this.workbench.revision;
    if (switched || this.shippedValues.size === 0) void this.#renderShipped(draft.envelope);
    this.workbench.proposalPreview = false;
    this.workbench.livePreview = false;
    this.announcement = label;
    this.syncStatus();
    this.persistSoon(0);
    return { ok: true, changed: true };
  }

  /**
   * Move the open theme onto this build's Cinder when it was made with another one. It runs as a
   * theme opens, never when another tab's save arrives: a digest has no order, so two tabs on
   * different builds would hand the theme back and forth.
   */
  protected async updateOpenedTheme(dropping: readonly string[] = []): Promise<void> {
    const opened = this.active;
    if (opened === null || isShippedBase(opened.draft.envelope.base)) return;
    await this.#serialized(async () => {
      const entry = this.active;
      // Another theme opened while this waited: it has its own update, and `dropping` is not its.
      if (entry?.draft.envelope.id !== opened.draft.envelope.id) return;
      if (isShippedBase(entry.draft.envelope.base)) return;
      const previous = entry.draft.envelope;
      const state = withoutChanges(editableState(previous), dropping);
      const update = await updateToShippedBase(
        { ...previous, ...state },
        entry.draft.revision,
        this.evaluator,
      ).catch((error) => {
        if (this.stopped) return null;
        throw error;
      });
      const current = this.library.entries[previous.id];
      if (update === null || this.stopped || current === undefined) return;
      const { envelope } = current.draft;
      // Another tab's version arrived meanwhile: it is not the theme that was checked.
      if (envelope.base !== previous.base || envelope.overrides !== previous.overrides) return;
      if (!update.ok) {
        this.workbench.paletteOpen = false;
        this.baseNotice = { kind: 'blocked', themeId: previous.id, changes: update.changes };
        return;
      }
      const moved: ThemeDraft = {
        ...current.draft,
        envelope: { ...update.envelope, name: envelope.name },
        revision: current.draft.revision + 1,
      };
      const label = 'Remove changes that no longer fit';
      this.setEntry({
        ...current,
        draft: withoutStaleInput(previous, moved),
        history: commitTransaction(current.history, 'edit', label, state),
      });
      this.baseNotice = { kind: 'updated', themeId: previous.id, previous };
      this.persistSoon(0, previous.id);
    });
  }

  /** Give up the changes that do not fit this build's Cinder, and update the theme. */
  async dropUnfitChanges(): Promise<void> {
    const changes = this.unfitChanges;
    if (changes === null) return;
    await this.updateOpenedTheme(changes.map(({ path }) => path));
    await this.render();
  }

  dismissBaseNotice(): void {
    this.baseNotice = null;
  }

  #replaceDraft(entry: ThemeEntry, draft: ThemeDraft): void {
    this.setEntry({ ...entry, draft });
    this.syncStatus();
    this.persistSoon(SAVE_DEBOUNCE_MS);
  }

  // --- partial input ----------------------------------------------------------------------

  /** Keep partial text apart from the committed revision; the preview keeps the last valid. */
  setInputBuffer(key: string, entry: InputBufferEntry): void {
    const active = this.active;
    if (active === null) return;
    this.#replaceDraft(active, setInput(active.draft, key, entry));
  }

  clearInputBuffer(key: string): void {
    const active = this.active;
    if (active === null) return;
    this.#replaceDraft(active, clearInput(active.draft, key));
  }

  // --- history ------------------------------------------------------------------------------

  beginGesture(kind: TransactionKind, label: string): void {
    const active = this.active;
    if (active !== null)
      this.setEntry({ ...active, history: beginGesture(active.history, kind, label) });
  }

  endGesture(): void {
    const active = this.active;
    if (active !== null) this.setEntry({ ...active, history: endGesture(active.history) });
  }

  dismissHistoryNotice(): void {
    const active = this.active;
    if (active !== null) this.setEntry({ ...active, history: dismissLimitNotice(active.history) });
  }

  #travel(direction: 'undo' | 'redo'): Promise<CommitOutcome> {
    return this.#serialized(async () => {
      const entry = this.active;
      if (entry === null) return { ok: false, message: 'No theme is open.', path: null };
      const before = direction === 'undo' ? this.undoLabel : this.redoLabel;
      const traveled = entry.history.entries[entry.history.cursor - (direction === 'undo' ? 1 : 0)];
      const history = direction === 'undo' ? undo(entry.history) : redo(entry.history);
      if (history.cursor === entry.history.cursor) return { ok: true, changed: false };
      const draft = restoreState(entry.draft, currentState(history));
      const verb = direction === 'undo' ? 'Undid' : 'Redid';
      const text = `${verb} ${before === null ? 'edit' : historyPhrase(before)}`;
      const outcome = await this.#install(entry, draft, history, text, {
        wholeTheme: traveled !== undefined && isWholeTheme(traveled.kind, traveled.label),
      });
      if (outcome.ok) this.noteAction(text);
      return outcome;
    });
  }

  /** Say in the app bar, for a moment, what an action changed. */
  noteAction(text: string): void {
    this.historyNotice = { text, serial: (this.historyNotice?.serial ?? 0) + 1 };
  }

  undo(): Promise<CommitOutcome> {
    return this.#travel('undo');
  }

  redo(): Promise<CommitOutcome> {
    return this.#travel('redo');
  }

  /**
   * Reset overrides at one scope as a single undoable transaction. A reset of the whole theme
   * also drops values typed and not applied: otherwise the theme still says "Not applied yet".
   */
  reset(scope: ResetScope, label: string): Promise<CommitOutcome> {
    const draft = this.draft;
    if (draft === null)
      return Promise.resolve({ ok: false, message: 'No theme is open.', path: null });
    const typed = scope.kind === 'theme' ? Object.keys(draft.inputBuffer) : [];
    return this.commit({
      kind: 'reset',
      label,
      state: resetState(editableState(draft.envelope), scope),
    }).then((outcome) => {
      if (outcome.ok && this.active?.draft.envelope.id === draft.envelope.id)
        for (const key of typed) this.clearInputBuffer(key);
      if (outcome.ok && outcome.changed) this.noteAction(`${label}. Undo brings it back.`);
      return outcome;
    });
  }

  /** The catalogue row's friendly name, for announcements. */
  protected nameOf(path: string): string {
    return catalogueRowByPath(path)?.name ?? path;
  }

  // --- autosave -----------------------------------------------------------------------------

  protected persistSoon(delay: number, id: string | null = this.library.activeId): void {
    if (this.persistence === null || id === null) return;
    clearTimeout(this.#saveTimer);
    if (delay === 0) void this.persistNow(id);
    else this.#saveTimer = setTimeout(() => void this.persistNow(id), delay);
  }

  /** Save one theme with compare-and-set; edits made while the write ran save again after it. */
  protected async persistNow(id: string): Promise<void> {
    const persistence = this.persistence;
    if (persistence === null) return;
    await persistence.save(
      () => this.library.entries[id] ?? null,
      (result, saved) => {
        if (result.ok) {
          const current = this.library.entries[id];
          if (current === undefined) return;
          const draft = markSaved(current.draft, saved.draft);
          this.setEntry({ ...current, draft });
          if (isDirty(draft)) this.persistSoon(SAVE_DEBOUNCE_MS, id);
        } else if (result.failure.kind === 'conflict') {
          this.onSaveConflict(id, result.failure.storedRevision ?? null);
        }
      },
    );
    this.syncStatus();
  }

  /** A write found a newer stored revision; the cross-tab layer decides what to offer. */
  protected onSaveConflict(_id: string, _storedRevision: number | null): void {}

  /** Flush a pending debounced save, then wait for the queue. Tests and unload use it. */
  async flush(): Promise<void> {
    clearTimeout(this.#saveTimer);
    const id = this.library.activeId;
    if (id !== null && this.persistence !== null) await this.persistNow(id);
    await this.persistence?.settled();
  }
}
