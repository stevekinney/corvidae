<script lang="ts" module>
  import type { LineDiff } from '@lostgradient/markdown';
  import type { Snippet } from 'svelte';

  import type {
    DiffViewerAnnotationSide,
    DiffViewerLineAnnotationContext,
    DiffViewerMode,
  } from './diff-viewer.types.ts';

  /**
   * One commentable target on this row (COR-514 / DR-4): a `same` row may
   * offer both `old` and `new`, a `modified` row offers both independently
   * (distinct line/text per side), and `added`/`removed` rows offer only the
   * side they exist on.
   */
  export type DiffLineAnnotationTarget = {
    side: DiffViewerAnnotationSide;
    /** Absolute, front-matter-offset-inclusive line number on `side`. */
    line: number;
    /** Unique DOM id for this control -- used for `focusAnchor` and instance isolation. */
    id: string;
    label: string;
    /** True while the diff is stale: creation is disabled, but the row itself still renders. */
    disabled?: boolean | undefined;
    /** Visible explanation shown next to a disabled control. */
    disabledReason?: string | undefined;
    onactivate: (event: MouseEvent) => void;
    onkeydown: (event: KeyboardEvent) => void;
  };

  export type DiffLineProps = {
    /** The line diff data */
    diff: LineDiff;
    /** Current view mode */
    viewMode: DiffViewerMode;
    /** Whether this line is selected */
    selected?: boolean;
    /** Called when user clicks this line (for navigation) */
    onselect?: (() => void) | undefined;
    /** Annotation controls to render for this row's commentable side(s). */
    annotationTargets?: DiffLineAnnotationTarget[] | undefined;
    /** Rendered next to each target's control. */
    lineAnnotation?: Snippet<[DiffViewerLineAnnotationContext]> | undefined;
    /** Additional CSS classes */
    class?: string;
  };
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  let {
    diff,
    viewMode,
    selected = false,
    onselect,
    annotationTargets,
    lineAnnotation,
    class: className,
  }: DiffLineProps = $props();

  function targetForSide(side: DiffViewerAnnotationSide): DiffLineAnnotationTarget | undefined {
    return annotationTargets?.find((target) => target.side === side);
  }

  /**
   * Whether this line should be visible based on view mode.
   * - Unified: show all line types
   * - Final: hide 'removed' lines (show current state)
   * - Original: hide 'added' lines (show baseline)
   */
  const isVisible = $derived.by(() => {
    if (diff.type === 'same') return true;
    if (viewMode === 'unified') return true;
    if (viewMode === 'final') return diff.type !== 'removed';
    if (viewMode === 'original') return diff.type !== 'added';
    return true;
  });

  /**
   * Whether this line is interactive (clickable for selection).
   * Same lines are not selectable.
   */
  const isInteractive = $derived(diff.type !== 'same' && onselect !== undefined);
  const accessibleLineLabel = $derived.by(() => {
    const text =
      diff.type === 'modified'
        ? viewMode === 'original'
          ? diff.oldText
          : viewMode === 'final'
            ? diff.newText
            : `${diff.oldText} changed to ${diff.newText}`
        : diff.text;
    const typeLabel =
      diff.type === 'added'
        ? 'Added line'
        : diff.type === 'removed'
          ? 'Removed line'
          : 'Modified line';
    return `${typeLabel}: ${text || 'blank line'}`;
  });
  const modifiedOldLineLabel = $derived.by(() =>
    diff.type === 'modified' ? `Removed line: ${diff.oldText || 'blank line'}` : 'Removed line',
  );
  const modifiedNewLineLabel = $derived.by(() =>
    diff.type === 'modified' ? `Added line: ${diff.newText || 'blank line'}` : 'Added line',
  );
  const removedGutter = $derived(viewMode === 'final' ? '' : '-');
  const modifiedSideGutter = $derived(
    viewMode === 'unified' ? '' : viewMode === 'final' ? '+' : '-',
  );
</script>

{#snippet annotationControl(target: DiffLineAnnotationTarget, secondary: boolean = false)}
  <button
    type="button"
    id={target.id}
    class="diff-annotation-control"
    data-cinder-annotation-secondary={secondary ? '' : undefined}
    data-cinder-annotation-control
    data-cinder-side={target.side}
    data-cinder-line={target.line}
    disabled={target.disabled}
    aria-label={target.label}
    onclick={target.onactivate}
    onkeydown={target.onkeydown}
  >
    +
  </button>
  {#if target.disabled && target.disabledReason}
    <span class="diff-annotation-disabled-hint">{target.disabledReason}</span>
  {/if}
  {#if lineAnnotation}
    {@render lineAnnotation({ side: target.side, line: target.line, diff })}
  {/if}
{/snippet}

{#if isVisible}
  {#if diff.type === 'same'}
    {const oldTarget = $derived(targetForSide('old'))}
    {const newTarget = $derived(targetForSide('new'))}
    <!-- Same line: static div, not interactive for navigation, but commentable. -->
    <div class={classNames('diff-line', className)}>
      <span class="diff-gutter"></span>
      <span class="diff-text">{diff.text || '\u00A0'}</span>
      <!-- An unchanged line is one line of text with two numbers, so it draws one "+": the new
           side's, or the old side's when there is no new one. The other stays in the document, in
           the tab order and reachable by `focusAnchor`, and is drawn only while it has focus. -->
      {#if oldTarget}{@render annotationControl(oldTarget, newTarget !== undefined)}{/if}
      {#if newTarget}{@render annotationControl(newTarget)}{/if}
    </div>
  {:else if diff.type === 'added'}
    <!-- Added line -->
    {const newTarget = $derived(targetForSide('new'))}
    {#if isInteractive}
      <span class="diff-row">
        <button
          class={classNames('diff-line diff-line-added', className)}
          data-selected={selected}
          aria-label={accessibleLineLabel}
          onclick={onselect}
          type="button"
        >
          <span class="diff-gutter">+</span>
          <span class="diff-text">{diff.text || '\u00A0'}</span>
        </button>
        {#if newTarget}{@render annotationControl(newTarget)}{/if}
      </span>
    {:else}
      <div
        class={classNames('diff-line diff-line-added', className)}
        data-selected={selected}
        role="group"
        aria-label={accessibleLineLabel}
      >
        <span class="diff-gutter">+</span>
        <span class="diff-text">{diff.text || '\u00A0'}</span>
        {#if newTarget}{@render annotationControl(newTarget)}{/if}
      </div>
    {/if}
  {:else if diff.type === 'removed'}
    <!-- Removed line: strikethrough only in unified view, plain text in original view -->
    {const showStrikethrough = $derived(viewMode === 'unified')}
    {const oldTarget = $derived(targetForSide('old'))}
    {#if isInteractive}
      <span class="diff-row">
        <button
          class={classNames(
            'diff-line',
            showStrikethrough ? 'diff-line-removed' : 'diff-line-removed-original',
            className,
          )}
          data-selected={selected}
          aria-label={accessibleLineLabel}
          onclick={onselect}
          type="button"
        >
          <span class="diff-gutter">{removedGutter}</span>
          <span class="diff-text">
            {#if showStrikethrough}
              <del>{diff.text || '\u00A0'}</del>
            {:else}
              {diff.text || '\u00A0'}
            {/if}
          </span>
        </button>
        {#if oldTarget}{@render annotationControl(oldTarget)}{/if}
      </span>
    {:else}
      <div
        class={classNames(
          'diff-line',
          showStrikethrough ? 'diff-line-removed' : 'diff-line-removed-original',
          className,
        )}
        data-selected={selected}
        role="group"
        aria-label={accessibleLineLabel}
      >
        <span class="diff-gutter">{removedGutter}</span>
        <span class="diff-text">
          {#if showStrikethrough}
            <del>{diff.text || '\u00A0'}</del>
          {:else}
            {diff.text || '\u00A0'}
          {/if}
        </span>
        {#if oldTarget}{@render annotationControl(oldTarget)}{/if}
      </div>
    {/if}
  {:else if diff.type === 'modified'}
    <!-- Modified line: unified renders paired old/new rows; side modes render one side. -->
    {const lineClass = $derived(
      viewMode === 'unified'
        ? 'diff-line-modified'
        : viewMode === 'final'
          ? 'diff-line-modified-final'
          : 'diff-line-modified-original',
    )}
    {const displayText = $derived(
      viewMode === 'unified' ? null : viewMode === 'final' ? diff.newText : diff.oldText,
    )}

    {const modifiedOldTarget = $derived(targetForSide('old'))}
    {const modifiedNewTarget = $derived(targetForSide('new'))}
    {#if viewMode === 'unified'}
      {#if isInteractive}
        <span class="diff-row">
          <button
            class={classNames('diff-line diff-line-removed', lineClass, className)}
            data-selected={selected}
            aria-label={modifiedOldLineLabel}
            onclick={onselect}
            type="button"
          >
            <span class="diff-gutter">-</span>
            <span class="diff-text"><del>{diff.oldText || '\u00A0'}</del></span>
          </button>
          {#if modifiedOldTarget}{@render annotationControl(modifiedOldTarget)}{/if}
        </span>
        <span class="diff-row">
          <button
            class={classNames('diff-line diff-line-added', lineClass, className)}
            data-selected={selected}
            aria-label={modifiedNewLineLabel}
            onclick={onselect}
            type="button"
          >
            <span class="diff-gutter">+</span>
            <span class="diff-text">{diff.newText || '\u00A0'}</span>
          </button>
          {#if modifiedNewTarget}{@render annotationControl(modifiedNewTarget)}{/if}
        </span>
      {:else}
        <div
          class={classNames('diff-line diff-line-removed', lineClass, className)}
          data-selected={selected}
          role="group"
          aria-label={modifiedOldLineLabel}
        >
          <span class="diff-gutter">-</span>
          <span class="diff-text"><del>{diff.oldText || '\u00A0'}</del></span>
          {#if modifiedOldTarget}{@render annotationControl(modifiedOldTarget)}{/if}
        </div>
        <div
          class={classNames('diff-line diff-line-added', lineClass, className)}
          data-selected={selected}
          role="group"
          aria-label={modifiedNewLineLabel}
        >
          <span class="diff-gutter">+</span>
          <span class="diff-text">{diff.newText || '\u00A0'}</span>
          {#if modifiedNewTarget}{@render annotationControl(modifiedNewTarget)}{/if}
        </div>
      {/if}
    {:else}
      {const activeSide = $derived(viewMode === 'final' ? 'new' : 'old')}
      {const activeTarget = $derived(activeSide === 'new' ? modifiedNewTarget : modifiedOldTarget)}
      {#if isInteractive}
        <span class="diff-row">
          <button
            class={classNames('diff-line', lineClass, className)}
            data-selected={selected}
            aria-label={accessibleLineLabel}
            onclick={onselect}
            type="button"
          >
            <span class="diff-gutter">{modifiedSideGutter}</span>
            <span class="diff-text">{displayText || '\u00A0'}</span>
          </button>
          {#if activeTarget}{@render annotationControl(activeTarget)}{/if}
        </span>
      {:else}
        <div
          class={classNames('diff-line', lineClass, className)}
          data-selected={selected}
          role="group"
          aria-label={accessibleLineLabel}
        >
          <span class="diff-gutter">{modifiedSideGutter}</span>
          <span class="diff-text">{displayText || '\u00A0'}</span>
          {#if activeTarget}{@render annotationControl(activeTarget)}{/if}
        </div>
      {/if}
    {/if}
  {/if}
{/if}

<style>
  .diff-line {
    display: flex;
    width: 100%;
    min-height: 1.5em;
  }

  /*
   * A row's `.diff-line` is a real <button> when the existing change-navigation
   * `onselect` is wired, so an annotation control (also a <button>) cannot
   * nest inside it -- nested interactive elements are invalid HTML. `.diff-row`
   * wraps the two as siblings without affecting the row's own layout: it uses
   * `display: contents` so its children lay out exactly as if `.diff-row`
   * were not there, and only exists to give the annotation control a
   * predictable place next to its row.
   */
  .diff-row {
    display: flex;
    flex-wrap: wrap;
    inline-size: 100%;
  }

  /* The row's own button takes the room the annotation control leaves, so the control sits at the
   * row's end instead of dropping onto a line of its own. */
  .diff-row > .diff-line {
    flex: 1 1 0;
    min-inline-size: 0;
  }

  /* The add-comment control is a fixed 24px gutter cell at the row's start, beside the +/- marker
   * and next to the code it comments on (at the row's end it sat over 1000px from the line at
   * desktop width). It is drawn while the row is hovered or holds focus, and always on a touch
   * screen, which has no hover; a row at rest shows only its text. It stays in the tab order, and
   * is not display:none, so a keyboard user and `focusAnchor` always reach it. */
  .diff-annotation-control {
    order: -1;
    flex: 0 0 auto;
    inline-size: 1.5rem;
    min-inline-size: 1.5rem;
    min-block-size: 1.5rem;
    padding: 0;
    /* The glyph is hidden at rest, not the cell: fading the whole cell would also hide the row tint
     * it carries, leaving an untinted 24px notch at the start of every changed row. */
    color: transparent;
    background: transparent;
    border: none;
    cursor: pointer;
    font-family: var(--cinder-font-mono);
  }

  /* The cell carries its row's tint, so a changed row's band runs the whole width of the viewer
   * instead of ending a cell short of its edge. */
  .diff-line-added > .diff-annotation-control,
  .diff-row:has(> .diff-line-added) > .diff-annotation-control,
  .diff-line-modified-final > .diff-annotation-control,
  .diff-row:has(> .diff-line-modified-final) > .diff-annotation-control {
    background: var(--cinder-status-success-background);
  }

  .diff-line-removed > .diff-annotation-control,
  .diff-row:has(> .diff-line-removed) > .diff-annotation-control,
  .diff-line-removed-original > .diff-annotation-control,
  .diff-row:has(> .diff-line-removed-original) > .diff-annotation-control,
  .diff-line-modified-original > .diff-annotation-control,
  .diff-row:has(> .diff-line-modified-original) > .diff-annotation-control {
    background: var(--cinder-status-danger-background);
  }

  /* A button face on hover and focus: a bare glyph on a tinted row did not read as pressable. */
  .diff-line:hover > .diff-annotation-control:not(:disabled),
  .diff-row:hover > .diff-annotation-control:not(:disabled),
  .diff-annotation-control:focus-visible {
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-raised);
    box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control);
  }

  .diff-line:hover > .diff-annotation-control:not(:disabled),
  .diff-line:focus-within > .diff-annotation-control:not(:disabled),
  .diff-row:hover > .diff-annotation-control:not(:disabled),
  .diff-row:focus-within > .diff-annotation-control:not(:disabled),
  .diff-annotation-control:focus-visible {
    color: var(--cinder-text-muted);
  }

  .diff-line:hover > .diff-annotation-control:disabled,
  .diff-line:focus-within > .diff-annotation-control:disabled,
  .diff-row:hover > .diff-annotation-control:disabled,
  .diff-row:focus-within > .diff-annotation-control:disabled {
    color: color-mix(in oklab, var(--cinder-text-muted) 50%, transparent);
  }

  @media (hover: none) {
    .diff-annotation-control:not(:disabled) {
      color: var(--cinder-text-muted);
    }

    .diff-annotation-control:disabled {
      color: color-mix(in oklab, var(--cinder-text-muted) 50%, transparent);
    }
  }

  .diff-annotation-control:hover:not(:disabled) {
    color: var(--cinder-accent-solid);
  }

  .diff-annotation-control:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width)
      var(--_cinder-diff-line-ring, var(--cinder-ring-color));
  }

  @media (forced-colors: active) {
    .diff-annotation-control:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }

  .diff-annotation-control:disabled {
    cursor: not-allowed;
  }

  /* The second control of an unchanged line is drawn only while it has focus. */
  .diff-annotation-control[data-cinder-annotation-secondary]:not(:focus-visible) {
    position: absolute;
    inline-size: 1px;
    min-block-size: 0;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    opacity: 0;
  }

  /* While the hidden second control holds focus it is the one that is drawn, so the primary one
   * steps aside: one "+" per line, never two side by side. It keeps its place in the tab order. */
  .diff-line:focus-within:has(
      > .diff-annotation-control[data-cinder-annotation-secondary]:focus-visible
    )
    > .diff-annotation-control:not([data-cinder-annotation-secondary]) {
    color: transparent;
  }

  .diff-annotation-disabled-hint {
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  button.diff-line {
    all: unset;
    display: flex;
    width: 100%;
    min-height: 1.5em;
    cursor: pointer;
    box-sizing: border-box;
  }

  /* Each diff line is a full-bleed row inside the scrollable viewer; an outset
     ring is clipped at the row edges, so paint an INSET ring (Strategy B-inset). */
  button.diff-line:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width)
      var(--_cinder-diff-line-ring, var(--cinder-ring-color));
  }

  @media (forced-colors: active) {
    button.diff-line:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }

  /* The active change is a tint and a bar on the row's inline-start edge. A box around the row
   * stopped short of the annotation control's cell and read as a focus ring on a page at rest. */
  .diff-line[data-selected='true'] {
    position: relative;
    background: color-mix(in oklch, var(--cinder-accent-solid), transparent 90%);
    z-index: 1;
  }

  .diff-line[data-selected='true']::before {
    content: '';
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    inline-size: calc(var(--cinder-ring-width) * 2);
    background: var(--cinder-accent-solid);
  }

  @media (forced-colors: active) {
    .diff-line[data-selected='true']::before {
      background: Highlight;
    }
  }

  .diff-gutter {
    flex-shrink: 0;
    width: 1.5rem;
    padding: var(--cinder-space-0-5) 0;
    text-align: center;
    color: var(--cinder-text-muted);
    user-select: none;
    font-weight: var(--cinder-font-medium);
  }

  .diff-text {
    flex: 1;
    padding: var(--cinder-space-0-5) var(--cinder-space-3);
    white-space: pre-wrap;
    word-wrap: break-word;
  }

  /* Added lines (DEP-47: underline provides non-color indicator for a11y) */
  .diff-line-added .diff-text {
    background: var(--cinder-status-success-background);
    text-decoration: underline;
    text-decoration-color: var(--cinder-status-success-solid);
    text-decoration-thickness: 2px;
    text-underline-offset: 2px;
  }

  .diff-line-added .diff-gutter {
    color: var(--cinder-status-success-text);
  }

  /* Removed lines */
  .diff-line-removed .diff-text {
    background: var(--cinder-status-danger-background);
  }

  .diff-line-removed .diff-gutter {
    color: var(--cinder-status-danger-text);
  }

  .diff-line-removed del {
    text-decoration: line-through;
    opacity: 0.8;
  }

  /* Removed lines in the original view take the same red as in the unified view: with no tint,
   * the removals read as near-white rows next to a coloured modified one. */
  .diff-line-removed-original .diff-text {
    background: var(--cinder-status-danger-background);
  }

  .diff-line-removed-original .diff-gutter {
    color: var(--cinder-status-danger-text);
  }

  /* Modified lines (unified view) */
  .diff-line-modified .diff-text {
    background: color-mix(in oklch, var(--cinder-status-info-background), transparent 85%);
  }

  .diff-line-modified .diff-gutter {
    color: var(--cinder-status-info-text);
  }

  /* Modified in final view (highlight subtly) */
  .diff-line-modified-final .diff-text {
    background: color-mix(in oklch, var(--cinder-status-info-background), transparent 85%);
  }

  .diff-line-modified-final .diff-gutter {
    color: var(--cinder-status-info-text);
  }

  /* A modified line in the original view is the removed side of the change, so it takes the removed
   * red like every other removal there, not a lavender of its own. */
  .diff-line-modified-original .diff-text {
    background: var(--cinder-status-danger-background);
  }

  .diff-line-modified-original .diff-gutter {
    color: var(--cinder-status-danger-text);
  }

  /* A modified line in the unified view is drawn as a removed row and an added row, and each also
   * carries the modified class. Those two rows read as a removal and an addition, so the red and
   * green tints win over the blue modified tint above; with the blue one winning, both rows were
   * the same colour and only the glyph told them apart. */
  .diff-line-modified.diff-line-removed .diff-text {
    background: var(--cinder-status-danger-background);
  }

  .diff-line-modified.diff-line-removed .diff-gutter {
    color: var(--cinder-status-danger-text);
  }

  .diff-line-modified.diff-line-added .diff-text {
    background: var(--cinder-status-success-background);
  }

  .diff-line-modified.diff-line-added .diff-gutter {
    color: var(--cinder-status-success-text);
  }
</style>
