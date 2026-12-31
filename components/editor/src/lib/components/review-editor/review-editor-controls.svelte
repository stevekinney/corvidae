<script lang="ts" module>
  import type { Snippet } from 'svelte';
  import type {
    ReviewEditorDiffViewMode as DiffViewMode,
    ReviewEditorViewType as ViewType,
  } from './review-editor.types.ts';

  export type ReviewEditorControlsProps = {
    /** Unique ID for accessibility */
    id: string;
    /** Current active view */
    activeView: ViewType;
    /** Panel IDs controlled by each top-level view option. */
    viewPanelIds?: Partial<Record<ViewType, string>>;
    /** Callback when view changes */
    onViewChange?: (view: ViewType) => void;
    /** Whether to show diff/summary tabs */
    showDiffTabs?: boolean;
    /** Diff statistics */
    diffStats?: { added: number; removed: number; modified: number };
    /** Current diff view mode (only shown in diff view). Supports bind:diffViewMode. */
    diffViewMode?: DiffViewMode;
    /** Whether there are content changes (for Revert All) */
    hasContentChanges?: boolean;
    /** Whether editor is readonly */
    readonly?: boolean;
    /** Callback for Revert All action */
    onRevertAll?: () => void;
    /** Comment count */
    commentCount?: number;
    /**
     * ID of the comments sidebar the comments toggle controls.
     *
     * Required, and deliberately not defaulted: this component is instantiated
     * with its own `id` (`{editorId}-controls`), so any fallback derived from
     * `id` yields `{editorId}-controls-sidebar` and points `aria-controls` at
     * an element that never exists. Making it required means a caller that
     * forgets it fails to typecheck instead of silently shipping a dangling
     * reference.
     */
    sidebarId: string;
    /** Whether sidebar is open */
    sidebarOpen?: boolean;
    /** Callback for sidebar toggle */
    onSidebarToggle?: () => void;
    /**
     * Formatting controls, rendered inline after the view switcher.
     *
     * The editor's formatting toolbar lives here rather than in a second bar
     * below: the diff and summary views already fold their controls into this
     * one, and a stacked pair cost ~90px of chrome before any document.
     */
    formatting?: Snippet | undefined;
    /** Trailing actions snippet (e.g., export menu) */
    trailing?: Snippet;
    /** Additional CSS class */
    class?: string;
  };
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    Badge,
    Button,
    Segment,
    SegmentedControl,
    DiffStatistics,
    Toolbar,
    FileText,
    GitBranch,
    MessageSquare,
    MoreHorizontal,
    Pencil,
    Popover,
    RotateCcw,
  } from '@lostgradient/cinder';

  let {
    id,
    activeView,
    viewPanelIds,
    onViewChange,
    showDiffTabs = true,
    diffStats,
    diffViewMode = $bindable<DiffViewMode>('unified'),
    hasContentChanges = false,
    readonly = false,
    onRevertAll,
    commentCount = 0,
    sidebarId,
    sidebarOpen = false,
    onSidebarToggle,
    formatting,
    trailing,
    class: className,
  }: ReviewEditorControlsProps = $props();

  function handleViewChange(view: ViewType) {
    onViewChange?.(view);
  }

  const commentsToggleLabel = $derived(
    `${sidebarOpen ? 'Close' : 'Open'} comments sidebar (${commentCount} ${
      commentCount === 1 ? 'comment' : 'comments'
    })`,
  );

  // Live announcer for comment count changes.
  let previousCommentCount = $state<number | null>(null);
  let liveAnnouncementText = $state('');

  // This effect writes to the same $state it reads (previousCommentCount), which
  // would normally loop. It does not: each run sets previousCommentCount equal
  // to commentCount, so the re-run triggered by that write hits the
  // `commentCount === previousCommentCount` guard and exits without writing
  // again. Keep that invariant if you edit this — only write when the values
  // differ.
  $effect(() => {
    // Do not announce on initial render — only on subsequent changes.
    if (previousCommentCount === null) {
      previousCommentCount = commentCount;
      return;
    }
    if (commentCount !== previousCommentCount) {
      previousCommentCount = commentCount;
      liveAnnouncementText = `${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`;
    }
  });
</script>

{#snippet diffViewModeControl(controlId: string)}
  <Toolbar aria-label="Diff view controls" class="controls-diff-toolbar">
    <SegmentedControl
      id={controlId}
      selectionMode="single"
      density="toolbar"
      detached
      label="Diff view mode"
      labelVisible={false}
      bind:value={diffViewMode}
    >
      <Segment value="unified">Unified</Segment>
      <Segment value="final">Final</Segment>
      <Segment value="original">Original</Segment>
    </SegmentedControl>
  </Toolbar>
{/snippet}

<!--
  `group`, not `toolbar`: this bar is a container of control groups rather than
  a flat set of toolbar widgets. It holds a `tablist` (never a valid child of
  `toolbar`) and, in the editor view, the editor's own `toolbar` — and a
  `toolbar` inside a `toolbar` is not a valid nesting either. `group` with a
  label describes what this actually is and keeps the children valid.
-->
<div
  {id}
  class={classNames('review-editor-controls', className)}
  role="group"
  aria-label="Review editor controls"
>
  <div class="controls-leading">
    {#if showDiffTabs}
      <SegmentedControl
        id="{id}-view-mode"
        label="Review editor view"
        labelVisible={false}
        variant="tablist"
        density="toolbar"
        value={activeView}
        onValueChange={handleViewChange}
        class="controls-view-mode"
      >
        <!--
          `controls` is only passed for the ACTIVE segment (cinder#1303). The view
          area below renders exactly one panel at a time via an `{#if}` chain — the
          other two views' panels are not in the document at all, not merely
          hidden — so an inactive tab's `aria-controls` would point at an id that
          does not exist. A dangling id reference is worse than an absent one: it
          fails "every IDREF resolves" (axe's aria-valid-attr-value, and any
          screen reader that follows the tab-to-panel relationship), where
          omitting `controls` on the inactive tabs is simply a tab that doesn't
          (yet) claim to control anything.
        -->
        <Segment
          value="editor"
          controls={activeView === 'editor' ? viewPanelIds?.editor : undefined}
        >
          {#snippet leading()}<Pencil class="cinder-icon-xs" />{/snippet}
          <span class="controls-view-mode-label">Editor</span>
        </Segment>
        <Segment value="diff" controls={activeView === 'diff' ? viewPanelIds?.diff : undefined}>
          {#snippet leading()}<GitBranch class="cinder-icon-xs" />{/snippet}
          <span class="controls-view-mode-label">Diff</span>
        </Segment>
        <Segment
          value="summary"
          controls={activeView === 'summary' ? viewPanelIds?.summary : undefined}
        >
          {#snippet leading()}<FileText class="cinder-icon-xs" />{/snippet}
          <span class="controls-view-mode-label">Summary</span>
        </Segment>
      </SegmentedControl>
    {/if}

    {#if diffStats && (diffStats.added > 0 || diffStats.removed > 0 || diffStats.modified > 0)}
      <div class="controls-diff-statistics">
        <!-- Bare "+9 ~1" chips say nothing to a first-time reader; the word says what they count.
             Each chip also names itself in a tooltip ("9 lines added"). In a narrow bar it goes. -->
        <span class="controls-diff-statistics-label" aria-hidden="true">Changes</span>
        <DiffStatistics
          variant="compact"
          density="toolbar"
          added={diffStats.added}
          removed={diffStats.removed}
          modified={diffStats.modified}
          zeroVisible={false}
        />
      </div>
    {/if}

    {#if formatting}
      <div class="controls-separator" aria-hidden="true"></div>
      <div class="controls-formatting">
        {@render formatting()}
      </div>
    {/if}

    {#if activeView === 'diff'}
      <div class="controls-separator controls-diff-mode-separator" aria-hidden="true"></div>
      <!--
        `SegmentedControl` here has no `variant="tablist"`, so it defaults to
        `variant="radiogroup"` (see segmented-control.svelte) — a `radiogroup`,
        unlike a `tablist`, is not forbidden inside `toolbar`. Its own segments
        already carry a roving tabindex (only the active one is tabbable), so
        `<Toolbar>` sees a single focusable item here and defers arrow-key
        handling to the radiogroup's own handler — matching how
        `@lostgradient/cinder`'s own "Toolbar with groups" example
        wraps a SegmentedControl.
      -->
      <div class="controls-diff-mode controls-diff-mode-inline">
        {@render diffViewModeControl(`${id}-diff-view-mode`)}
      </div>
    {/if}
  </div>

  <!--
    NOT wrapped in `<Toolbar>`, though it would be ARIA-valid to do so — none of
    these controls is a tablist or a nested toolbar.

    An earlier pass attributed this to a `<Toolbar>` defect, claiming a leading
    `{#if}` child silently drops every following sibling. That claim was tested
    directly and does NOT reproduce: a `<Toolbar>` with a leading `{#if}` renders
    all its siblings with the condition either true or false, and `Toolbar` only
    does `{@render children()}` plus a MutationObserver for focus tracking — it
    never moves or removes nodes. No upstream bug was filed, because there is no
    evidence of one.

    So this cluster stays in ordinary Tab order by choice, not by workaround.
    Roving tabindex would buy little here: these are three unrelated actions
    (revert, comments toggle, export), not a homogeneous control group a user
    arrows through. If someone does want `Toolbar` semantics here later, start
    from a fresh reproduction rather than this note.
  -->
  <div class="controls-trailing">
    {#if activeView === 'diff'}
      <div class="controls-diff-mode-overflow">
        <Popover lazy label="Diff view options" placement="bottom-end" focusManagement="panel">
          {#snippet trigger()}
            <Button variant="ghost" size="sm" aria-label="Diff view options" iconOnly>
              <MoreHorizontal class="cinder-icon-sm" />
            </Button>
          {/snippet}
          <div class="controls-diff-mode-popover">
            {@render diffViewModeControl(`${id}-diff-view-mode-overflow`)}
          </div>
        </Popover>
      </div>
    {/if}

    {#if activeView === 'diff' && hasContentChanges && !readonly}
      <Button
        variant="ghost"
        size="sm"
        onclick={onRevertAll}
        aria-label="Revert all changes"
        title="Revert all changes"
      >
        <RotateCcw class="cinder-icon-sm" />
        <span class="cinder-sr-only">Revert All</span>
      </Button>
    {/if}

    <div class="comments-toggle-wrapper">
      <Button
        variant="ghost"
        size="sm"
        id={`${sidebarId}-toggle`}
        onclick={onSidebarToggle}
        aria-expanded={sidebarOpen}
        aria-controls={sidebarId}
        aria-label={commentsToggleLabel}
        title={sidebarOpen ? 'Close comments sidebar' : 'Open comments sidebar'}
      >
        <MessageSquare class="cinder-icon-sm" />
        <Badge aria-hidden="true" size="sm" variant="neutral">{commentCount}</Badge>
      </Button>
    </div>

    {#if trailing}
      {@render trailing()}
    {/if}
  </div>
</div>

<!-- Polite live announcer for comment count changes. Empty on initial render. -->
<div
  role="status"
  aria-live="polite"
  aria-atomic="true"
  class="comments-count-announcer cinder-sr-only"
>
  {liveAnnouncementText}
</div>

<style>
  .review-editor-controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-1) var(--cinder-space-2);
    /* Background inherited from .review-editor-container per surface nesting rule. */
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md) var(--cinder-radius-md) 0 0;
    border-bottom: none;
    min-height: 2.5rem;
    flex-wrap: nowrap;
    min-width: 0;
    overflow: hidden;
    container-type: inline-size;
  }

  .controls-leading {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    flex-wrap: nowrap;
    flex: 1 1 auto;
    min-width: 0;
  }

  .controls-trailing {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    flex-wrap: nowrap;
    flex: 0 0 auto;
  }

  /* The hosted formatting toolbar sheds its standalone chrome — it is a group
     inside this bar now, not a bar of its own. Its flexible slot gives the
     nested priority-plus toolbar a real width budget at narrow sizes. */
  .controls-formatting {
    display: flex;
    align-items: center;
    flex: 1 1 0;
    min-width: 0;
  }

  .controls-formatting :global(.editor-toolbar) {
    border: none;
    border-radius: 0;
    background: none;
    /* It clips what it holds, so it pads by the ring width on every side, or a button at its edge
       has its focus ring cut, and takes the room back with a matching negative margin. */
    padding: var(--cinder-ring-width);
    margin: calc(var(--cinder-ring-width) * -1);
    min-block-size: auto;
    min-width: 0;
    inline-size: 100%;
    max-inline-size: 100%;
    flex: 1 1 0;
    overflow: hidden;
  }

  .controls-formatting :global(.toolbar-separator) {
    margin-inline: var(--cinder-space-0-5);
  }

  .controls-diff-statistics {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-1-5);
    flex: 0 0 auto;
  }

  .controls-diff-statistics-label {
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    white-space: nowrap;
  }

  .controls-diff-mode {
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
  }

  /* The Toolbar is an inline-size container, so its intrinsic width is zero: sized to its content
   * inside a shrink-to-fit parent it collapsed to a sliver (a stray "(" after the change counts at
   * desktop width). It takes the room the leading group has left instead, which is definite. */
  .controls-diff-mode :global(.controls-diff-toolbar) {
    gap: var(--cinder-space-1);
    flex: 1 1 auto;
    flex-wrap: nowrap;
  }

  .controls-diff-mode :global(.cinder-segmented-control) {
    min-block-size: var(--cinder-control-height-sm);
  }

  .controls-diff-mode-overflow {
    display: none;
  }

  .controls-diff-mode-popover {
    padding: var(--cinder-space-1);
  }

  .controls-separator {
    width: 1px;
    height: 1rem;
    background: var(--cinder-border);
    flex-shrink: 0;
  }

  /* =========================================================================
   * Unified control heights
   * The toolbar row uses --cinder-control-height-sm (32px) as the shared
   * tier: SegmentedControl + DiffStatistics opt in via density="toolbar",
   * Button (size="sm") already maps there through its alias. SegmentedControl's
   * density="toolbar" pins min-block-size to that tier while delegating font
   * and inline padding to its compact `sm` rule, so the toolbar row stays
   * aligned without requiring per-instance height overrides below.
   * ========================================================================= */

  /* Comments toggle button with badge — locally scoped via the wrapper. */
  .comments-toggle-wrapper :global(.cinder-button) {
    gap: var(--cinder-space-1);
  }

  /* A count of one digit is a circle, not a narrow oval: the badge is as wide as it is tall. */
  .comments-toggle-wrapper :global(.cinder-badge) {
    box-sizing: border-box;
    min-inline-size: 1.125rem;
    justify-content: center;
  }

  /* A narrow bar keeps every view's word and the change counts: three bare glyphs and a bar with no
   * counts told a phone reader neither what the tabs were nor what had changed (rounds two and
   * three). The icons give way instead, and the leading group wraps rather than clipping. */
  @container (max-width: 24rem) {
    .controls-leading {
      flex-wrap: wrap;
      row-gap: var(--cinder-space-1);
    }

    /* When the leading group wraps to a second row the actions stay level with the first row (the
     * tabs) instead of centring against both, which dropped them 7 to 10px below the tab text. */
    .controls-trailing {
      align-self: flex-start;
    }

    .controls-view-mode-label {
      white-space: nowrap;
    }

    /* A wrapped group can end a row on a divider with nothing after it, so the dividers give way
     * here: the groups are told apart by their gap instead. */
    .controls-separator {
      display: none;
    }

    .controls-leading :global([role='tablist'] .cinder-icon-xs) {
      display: none;
    }
  }

  /* The word "Changes" goes below 56rem, as the "Copy as" word does, and so do the view tabs'
     * glyphs (their words stay): the formatting actions keep the room at 848px. */
  @container (max-width: 56rem) {
    .controls-diff-statistics-label {
      display: none;
    }

    .controls-leading :global([role='tablist'] .cinder-icon-xs) {
      display: none;
    }
  }

  @container (max-width: 34rem) {
    .controls-formatting {
      flex: 0 0 auto;
    }

    /* The toolbar pads by the ring width on each side (the rule above), so its slot is the control
     * plus both paddings: the one button it holds then sits inside its edge. */
    .controls-formatting :global(.editor-toolbar) {
      inline-size: calc(var(--cinder-control-height-sm) + 2 * var(--cinder-ring-width));
      max-inline-size: calc(var(--cinder-control-height-sm) + 2 * var(--cinder-ring-width));
      flex: 0 0 auto;
    }

    .controls-diff-mode-inline,
    .controls-diff-mode-separator {
      display: none;
    }

    .controls-diff-mode-overflow {
      display: flex;
      align-items: center;
    }
  }
</style>
