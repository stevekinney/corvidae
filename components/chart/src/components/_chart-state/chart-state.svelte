<script lang="ts">
  import type { Snippet } from 'svelte';
  import Spinner from '@lostgradient/spinner/components/spinner/spinner.svelte';
  import './chart-state.css';

  let {
    kind,
    message,
    content,
  }: {
    /** Whether the chart is waiting for data (`'loading'`) or has none to draw (`'empty'`). */
    kind: 'loading' | 'empty';
    /** The default words shown when `content` is not supplied. */
    message: string;
    /**
     * Consumer content that replaces the default message. A loading state still draws its spinner
     * above it and an empty state its chart glyph, so a custom message is never bare text in a box.
     */
    content?: Snippet | undefined;
  } = $props();
</script>

<div class="cinder-chart-state" data-cinder-kind={kind}>
  {#if kind === 'loading'}
    <Spinner size="md" />
  {:else}
    <svg
      class="cinder-chart-state__glyph"
      width="32"
      height="32"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  {/if}
  {#if content}
    {@render content()}
  {:else}
    <span>{message}</span>
  {/if}
</div>
