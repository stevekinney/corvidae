<script lang="ts" module>
  export type { JsonDiffViewerProps } from './json-diff-viewer.types.ts';
</script>

<script lang="ts">
  import type { JsonDiffViewerProps } from './json-diff-viewer.types.ts';
  import JsonDiffViewerLevel from './_json-diff-viewer-level.svelte';
  import EmptyState from '../empty-state/empty-state.svelte';
  import { classNames } from '../../utilities/class-names.ts';
  import { diffJsonValues } from './json-diff-viewer.diff.ts';

  let {
    before,
    after,
    label = 'JSON differences',
    maxDepth = 50,
    class: className,
  }: JsonDiffViewerProps = $props();

  const level = $derived(diffJsonValues(before, after, maxDepth));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -- the viewer scrolls, so the keyboard must reach it. -->
<div
  class={classNames('cinder-json-diff-viewer', className)}
  role="group"
  aria-label={label}
  tabindex="0"
>
  {#if level.changes.length === 0}
    <EmptyState kind="done" title="No differences" />
  {:else}
    <JsonDiffViewerLevel {level} />
  {/if}
</div>
