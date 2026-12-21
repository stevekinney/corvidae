<script lang="ts">
  import type { Snippet } from 'svelte';
  import './theme-builder.css';

  let { children }: { children: Snippet } = $props();
</script>

{@render children()}

<style>
  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
  }

  :global(html) {
    color-scheme: light dark;
  }

  :global(html),
  :global(body) {
    margin: 0;
    padding: 0;
    min-height: 100%;
  }

  :global(body) {
    background-color: var(--cinder-surface-canvas);
    color: var(--cinder-text-default);
    font-family: var(--cinder-font-sans);
    font-size: var(--cinder-text-base);
    line-height: var(--cinder-leading-normal);
  }
</style>
