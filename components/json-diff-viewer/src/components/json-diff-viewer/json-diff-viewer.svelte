<script lang="ts" module>
  export type { JsonDiffViewerProps } from './json-diff-viewer.types.ts';
</script>

<script lang="ts">
  import type { JsonDiffViewerProps } from './json-diff-viewer.types.ts';
  import JsonDiffViewerLevel from './_json-diff-viewer-level.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { scrollEdgeFade } from '@lostgradient/foundation/utilities/attachments.ts';
  import { diffJsonValues } from './json-diff-viewer.diff.ts';
  import './json-diff-viewer.css';

  let {
    before,
    after,
    label = 'JSON differences',
    maxDepth = 50,
    class: className,
  }: JsonDiffViewerProps = $props();

  const level = $derived(diffJsonValues(before, after, maxDepth));
</script>

<!-- The frame paints the surface; the scroller inside it paints nothing, so the edge fade (a mask)
     fades only the rows. A comparison taller than the cap fades at the edge that has more past it,
     so a row cut off at the edge reads as scrollable. -->
<div class={classNames('cinder-json-diff-viewer', className)}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -- the viewer scrolls, so the keyboard must reach it. -->
  <div
    class="cinder-json-diff-viewer__scroller"
    role="group"
    aria-label={label}
    tabindex="0"
    {@attach scrollEdgeFade('block')}
  >
    {#if level.changes.length === 0}
      <EmptyState kind="done" title="No differences" />
    {:else}
      <JsonDiffViewerLevel {level} />
    {/if}
  </div>
</div>
