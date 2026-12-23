/**
 * The workbench's shared state: the seam the draft/history model (COR-490) and the token
 * editors (COR-489, COR-263, COR-488) plug into.
 *
 * What the shell owns is deliberately small: which token is selected, which concrete
 * context is active, which preview scene is showing, the preview revision, and which of
 * the shell's surfaces are open (the checks drawer, the phone editor sheet, the expanded
 * phone preview). Everything else (draft values, history, findings) reaches the shell
 * through `setProperties` (the committed variable map the preview renders) and the status
 * fields. Selecting a scene, opening a surface, or changing the context never touches
 * `selectedTokenPath`. Only `selectToken` changes it, and `selectGroup` calls it when the
 * selected token is not in the category being shown.
 */

import type { PaletteFamily } from '@lostgradient/cinder/tokens/runtime';
import {
  catalogueRowByPath,
  groupStartPath,
  NO_FILTERS,
  startingSelection,
  type CatalogueFilters,
  type CatalogueGroupId,
} from './theme-builder-catalogue.ts';

import type { ExportReadiness } from './theme-check-types.ts';
import type { ThemePreviewContext, ThemePreviewProperty } from './theme-preview-message.ts';
import { EVERYTHING_PREVIEW_ID, resolvePreviewSelection } from './theme-preview-selection.ts';
import type { SaveIndicator } from './theme-save-status.ts';

type PreviewPhase = 'loading' | 'ready' | 'error';

export type PreviewStatus = {
  phase: PreviewPhase;
  /** The revision the frame last acknowledged, or `null` before any. */
  appliedRevision: number | null;
  /** The named error of the latest rejected message; the last-valid preview stays. */
  error: { code: string; message: string } | null;
};

export type SaveStatus = 'saved' | 'unsaved';

export class ThemeWorkbenchState {
  themeName = $state('Cinder default');
  selectedTokenPath = $state<string | null>(startingSelection().path);
  /** The context the preview shows: the last one whose map has landed. */
  context = $state<ThemePreviewContext>({ colorMode: 'light', motion: 'default' });
  /**
   * A context change that was asked for and has not landed yet. The runtime evaluates off the
   * main thread, so a change lands a moment after it is made; the controls read the
   * requested context so a second change builds on the first instead of undoing it.
   */
  pendingContext = $state.raw<ThemePreviewContext | null>(null);
  /** What the preview shows: Everything, a scene or one component (`theme-preview-selection.ts`). */
  sceneId = $state(EVERYTHING_PREVIEW_ID);
  /** How many places in the preview the latest edit changed, as the frame measured it. */
  changeReport = $state.raw<{ revision: number; places: number } | null>(null);
  /** The revision whose change report has had its moment: its note goes with its outlines. */
  changeReportFaded = $state.raw<number | null>(null);
  /**
   * The revision the builder opened on, once the stored draft has rendered. Loading is not an
   * edit, so only revisions after it are reported as changes.
   */
  openedRevision = $state<number | null>(null);
  /** The latest revision requested of the preview; it only ever grows. */
  revision = $state(0);
  /** The committed variable map the preview renders. */
  properties = $state.raw<readonly ThemePreviewProperty[]>([]);
  /** Whether the checks drawer is open. The checks keep running while it is closed. */
  checksOpen = $state(false);
  /** Whether the editor sheet is open; only the phone layout shows the editor in a sheet. */
  editorSheetOpen = $state(false);
  /**
   * The height the phone's editor sheet rests at. It opens at half the screen so the preview
   * strip above it stays in view, and folds to its title bar when the preview is brought forward.
   */
  editorSheetDetent = $state<'peek' | 'medium' | 'large'>('medium');
  /**
   * Whether the sheet takes keyboard focus as it opens: yes when a button opened it to edit
   * (Edit the brand color), no when a token row did, so browsing the list carries on.
   */
  editorSheetTakesFocus = $state(false);
  /** Whether the phone layout shows the preview at full height instead of as a strip. */
  previewExpanded = $state(false);
  /** Pick mode (UX audit B12): a click in the preview names the tokens under it. */
  picking = $state(false);
  /** What the last pick named: the part, and the token paths its rules read. */
  picked = $state.raw<{ description: string; paths: readonly string[] } | null>(null);
  /** Whether the editor shows the palette generator (COR-263) in place of the selected token. */
  paletteOpen = $state(false);
  /** Whether an editor's Advanced section is open; it stays as chosen from token to token. */
  advancedOpen = $state(false);
  /** Keep the dependent colors visible when the editor moves between the column and sheet. */
  colorDependentsOpen = $state(false);
  /**
   * Whether a scale preset lists every value before applying; off, it applies at once (UX audit
   * B7). It stays as chosen from token to token and from spacing to radius.
   */
  reviewPresets = $state(false);
  /** The family and seed the palette generator starts from when a color editor opens it. */
  paletteStart = $state.raw<{ family: PaletteFamily; seed: string } | null>(null);

  /** Open the palette generator, optionally starting from a family and a seed color. */
  openPalette(start: { family: PaletteFamily; seed: string } | null = null): void {
    this.paletteStart = start;
    this.paletteOpen = true;
  }
  groupId = $state<CatalogueGroupId>(startingSelection().group);
  filter = $state('');
  /** The changed, alias, and recipe filters; each active one must hold. */
  filters = $state.raw<CatalogueFilters>(NO_FILTERS);
  /** True while the invalid-input buffer diverges from the last-valid revision (COR-490). */
  previewIsLastValid = $state(false);
  /** True while the preview shows an uncommitted palette proposal (COR-263). */
  proposalPreview = $state(false);
  /** True while the preview shows a typed value that is not applied yet. */
  livePreview = $state(false);
  /**
   * Set by the draft controller: a context change is evaluated against the draft there and
   * lands through `applyContext`, so the preview never shows one context's map under another.
   */
  contextChangeHandler: ((context: ThemePreviewContext) => void) | null = null;
  saveStatus = $state<SaveStatus>('saved');
  /** Actionable copy for a storage failure; `null` while persistence is healthy. */
  storageNotice = $state.raw<Pick<SaveIndicator, 'notice' | 'actions'> | null>(null);
  /** Outstanding findings: accessibility errors, items to review and invalid source. */
  findingsCount = $state(0);
  /** What the checks say about exporting the committed revision (COR-259). */
  exportReadiness = $state<ExportReadiness>('checking');
  preview = $state.raw<PreviewStatus>({ phase: 'loading', appliedRevision: null, error: null });

  /** Whether the Source and dependencies disclosure is open; it stays open as the selection moves. */
  sourceDisclosureOpen = $state(false);
  /** The token a followed dependent or recipe input was reached from (COR-488), or `null`. */
  originTokenPath = $state<string | null>(null);

  /** Choosing a token shows its editor, so it also closes the palette generator. */
  selectToken(path: string | null): void {
    this.selectedTokenPath = path;
    this.originTokenPath = null;
    this.paletteOpen = false;
  }

  /**
   * Select a dependent or recipe input through the catalogue, remembering where the author
   * came from. A chain of follows returns to the first token, the originating one. The
   * concrete context is not touched.
   */
  followToken(path: string, from: string): void {
    const row = catalogueRowByPath(path);
    if (row === undefined) return;
    this.originTokenPath ??= from;
    this.selectedTokenPath = path;
    this.groupId = row.group;
  }

  /** Back to originating token: select it again and forget the trail. */
  returnToOrigin(): string | null {
    const origin = this.originTokenPath;
    if (origin === null) return null;
    this.originTokenPath = null;
    this.selectedTokenPath = origin;
    const row = catalogueRowByPath(origin);
    if (row !== undefined) this.groupId = row.group;
    return origin;
  }

  /**
   * A preview change (Everything, a scene, a component) asks the preview for a new revision and
   * leaves the selected token alone.
   */
  selectScene(sceneId: string): void {
    if (resolvePreviewSelection(sceneId) === undefined || sceneId === this.sceneId) return;
    this.sceneId = sceneId;
    this.revision += 1;
  }

  /** Send the preview the same state again, as a new revision: something outside it changed. */
  refreshPreview(): void {
    this.revision += 1;
  }

  /** The context the controls show: the pending change if there is one, else the applied one. */
  get requestedContext(): ThemePreviewContext {
    return this.pendingContext ?? this.context;
  }

  /** A context switch is not an edit: it keeps the selection and the properties. */
  setContext(context: ThemePreviewContext): void {
    const requested = this.requestedContext;
    if (context.colorMode === requested.colorMode && context.motion === requested.motion) {
      return;
    }
    if (this.contextChangeHandler !== null) {
      this.pendingContext = context;
      this.contextChangeHandler(context);
      return;
    }
    this.context = context;
    this.revision += 1;
  }

  /** The controller could not land the requested context; the controls show the applied one. */
  dropPendingContext(context: ThemePreviewContext): void {
    const pending = this.pendingContext;
    if (pending?.colorMode === context.colorMode && pending.motion === context.motion) {
      this.pendingContext = null;
    }
  }

  /** Land a context switch together with that context's committed map: one preview revision. */
  applyContext(context: ThemePreviewContext, properties: readonly ThemePreviewProperty[]): void {
    this.context = context;
    this.dropPendingContext(context);
    this.properties = properties;
    this.revision += 1;
  }

  /** Replace the committed variable map; the preview re-renders from the new revision. */
  setProperties(properties: readonly ThemePreviewProperty[]): void {
    this.properties = properties;
    this.revision += 1;
  }

  /** Mirror the draft's persistence state (COR-490) into the toolbar's save status. */
  setPersistence(indicator: SaveIndicator): void {
    this.saveStatus = indicator.label === 'Saved locally' ? 'saved' : 'unsaved';
    this.storageNotice =
      indicator.notice === null ? null : { notice: indicator.notice, actions: indicator.actions };
  }

  /** Mirror the checks panel's result into the toolbar. */
  setChecks(summary: { findings: number; readiness: ExportReadiness }): void {
    this.findingsCount = summary.findings;
    this.exportReadiness = summary.readiness;
  }

  /**
   * Bring the preview forward: on a phone the strip grows to full height and an open editor
   * sheet folds to its title bar, keeping what it holds (a palette in progress) for later.
   */
  showPreview(): void {
    this.previewExpanded = true;
    if (this.editorSheetOpen) this.editorSheetDetent = 'peek';
  }

  /** What the latest edit changed in the view, once the frame has drawn that very revision. */
  get shownChangeReport(): { revision: number; places: number } | null {
    const report = this.changeReport;
    return report !== null &&
      report.revision === this.revision &&
      report.revision !== this.changeReportFaded &&
      this.openedRevision !== null &&
      report.revision > this.openedRevision
      ? report
      : null;
  }

  /**
   * Whether the preview has a note: a proposal or a value previewed, a value not applied yet, or
   * what a change did.
   */
  get hasPreviewNote(): boolean {
    return (
      this.proposalPreview ||
      this.livePreview ||
      this.previewIsLastValid ||
      this.shownChangeReport !== null
    );
  }

  /**
   * On a phone the note goes in the open editor sheet, under Apply: from the top of the page the
   * half-height sheet covers the line under the preview strip.
   */
  get previewNoteInSheet(): boolean {
    return this.editorSheetOpen && this.editorSheetDetent !== 'peek';
  }

  /** Open the phone's editor sheet at half height, under the preview strip. */
  openEditorSheet({ takeFocus = false }: { takeFocus?: boolean } = {}): void {
    this.editorSheetTakesFocus = takeFocus;
    this.editorSheetDetent = 'medium';
    this.editorSheetOpen = true;
  }

  /**
   * Show a category. The editor always shows a token from the list beside it, so when the
   * selected token is in another category the category's first token is selected instead.
   */
  selectGroup(groupId: CatalogueGroupId): void {
    this.groupId = groupId;
    if (catalogueRowByPath(this.selectedTokenPath)?.group === groupId) return;
    const first = groupStartPath(groupId);
    if (first !== null) this.selectToken(first);
  }

  setFilter(filter: string): void {
    this.filter = filter;
  }

  setFilters(filters: CatalogueFilters): void {
    this.filters = filters;
  }

  noteFrameLoading(): void {
    this.preview = { phase: 'loading', appliedRevision: null, error: null };
  }

  noteApplied(revision: number, changedPlaces: number | null = null): void {
    this.preview = { phase: 'ready', appliedRevision: revision, error: null };
    // A measured edit replaces the last report; an unmeasured revision (a new view, a light and
    // dark switch) clears it, since the count it gave was for another view.
    this.changeReport = changedPlaces === null ? null : { revision, places: changedPlaces };
  }

  /** A rejection keeps the last-valid preview and names the error. */
  noteRejected(error: { code: string; message: string }): void {
    this.preview = { ...this.preview, phase: 'error', error };
  }

  /** True while the frame has not yet acknowledged the latest revision. */
  get previewIsStale(): boolean {
    return this.preview.appliedRevision !== this.revision;
  }
}
