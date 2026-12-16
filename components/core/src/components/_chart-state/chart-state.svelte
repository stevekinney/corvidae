<script lang="ts">
  import type { Snippet } from 'svelte';
  import Spinner from '../spinner/spinner.svelte';

  let {
    kind,
    message,
    content,
  }: {
    /** Whether the chart is waiting for data (`'loading'`) or has none to draw (`'empty'`). */
    kind: 'loading' | 'empty';
    /** The default words shown when `content` is not supplied. */
    message: string;
    /** Consumer content that replaces the default message and spinner. */
    content?: Snippet | undefined;
  } = $props();
</script>

<div class="cinder-chart-state" data-cinder-kind={kind}>
  {#if content}
    {@render content()}
  {:else if kind === 'loading'}
    <Spinner size="sm" />
    <span>{message}</span>
  {:else}
    <span>{message}</span>
  {/if}
</div>
