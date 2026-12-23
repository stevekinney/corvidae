<script lang="ts" module>
  export type {
    TerminalFrameDimensions,
    TerminalFrameProps,
    TerminalFrameStatus,
  } from './terminal-frame.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { scrollEdgeFade } from '@lostgradient/foundation/utilities/attachments.ts';
  import { default as Grid } from '@lostgradient/grid/components/grid/index.ts';
  import type { TerminalFrameProps } from './terminal-frame.types.ts';
  import '@lostgradient/grid/components/grid/grid.css';
  import './terminal-frame.css';

  let {
    title,
    status = 'connecting',
    announceStatus = true,
    error,
    onReloadRequest,
    onDimensionsChange,
    columnWidth = 8,
    rowHeight = 18,
    children,
    class: customClassName,
    ...rest
  }: TerminalFrameProps = $props();

  let viewport: HTMLDivElement;
  let previousColumns = -1;
  let previousRows = -1;
  let latestDimensions = $state<{ cols: number; rows: number }>();
  const titleId = $props.id();
  // Whether the viewport has content past its edge. Only then is it a keyboard scroll target (a
  // labelled, focusable region); a frame that fits its content adds no tab stop.
  let scrollable = $state(false);

  function measureScrollable(): void {
    if (!viewport) return;
    scrollable =
      viewport.scrollWidth - viewport.clientWidth > 1 ||
      viewport.scrollHeight - viewport.clientHeight > 1;
  }

  // Content changes re-measure here; a resize of the viewport re-measures in the observer below.
  function trackScrollable(node: HTMLElement): (() => void) | undefined {
    measureScrollable();
    if (typeof MutationObserver === 'undefined') return undefined;
    const mutationObserver = new MutationObserver(measureScrollable);
    mutationObserver.observe(node, { childList: true, subtree: true, characterData: true });
    return () => mutationObserver.disconnect();
  }

  $effect(() => {
    if (
      !viewport ||
      typeof ResizeObserver === 'undefined' ||
      !Number.isFinite(columnWidth) ||
      columnWidth <= 0 ||
      !Number.isFinite(rowHeight) ||
      rowHeight <= 0
    )
      return;

    const observer = new ResizeObserver((entries) => {
      measureScrollable();
      const entry = entries[0];
      if (!entry) return;
      if (entry.contentRect.width <= 0 || entry.contentRect.height <= 0) return;
      const columns = Math.max(1, Math.floor(entry.contentRect.width / columnWidth));
      const rows = Math.max(1, Math.floor(entry.contentRect.height / rowHeight));
      if (columns === previousColumns && rows === previousRows) return;
      previousColumns = columns;
      previousRows = rows;
      latestDimensions = { cols: columns, rows };
      onDimensionsChange?.(latestDimensions);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  });

  $effect(() => {
    const handler = onDimensionsChange;
    const dimensions = untrack(() => latestDimensions);
    if (handler && dimensions) handler(dimensions);
  });
</script>

<div
  {...rest}
  class={classNames('cinder-terminal-frame', customClassName)}
  data-cinder-status={status}
  role="region"
  aria-labelledby={titleId}
>
  <Grid as="header" columns="1fr auto 1fr" gap="0" class="cinder-terminal-frame__chrome">
    <span class="cinder-terminal-frame__traffic-lights" aria-hidden="true">
      <span></span><span></span><span></span>
    </span>
    <h2 id={titleId} class="cinder-terminal-frame__title">{title}</h2>
    <span
      class="cinder-terminal-frame__status"
      role={announceStatus ? 'status' : undefined}
      aria-atomic={announceStatus ? 'true' : undefined}>{status}</span
    >
  </Grid>

  {#if error}
    <div class="cinder-terminal-frame__error" role="alert">
      <span>{error}</span>
      {#if onReloadRequest}
        <button type="button" class="cinder-terminal-frame__reload" onclick={onReloadRequest}
          >Reload</button
        >
      {/if}
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex (A region that scrolls must be reachable by keyboard.) -->
  <div
    class="cinder-terminal-frame__viewport"
    bind:this={viewport}
    role={scrollable ? 'region' : undefined}
    aria-label={scrollable ? `${title} output` : undefined}
    tabindex={scrollable ? 0 : undefined}
    {@attach trackScrollable}
    {@attach scrollEdgeFade('inline')}
  >
    {@render children()}
  </div>
</div>
