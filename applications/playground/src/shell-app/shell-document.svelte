<script lang="ts">
  /** The document around the landing and Markdown pages: head, stylesheet and page-wide rules. */
  import { trackInputModality } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  import type { LandingDocumentData, ProseDocumentData } from '../native-document-data.ts';

  let {
    data,
    children,
  }: {
    data: Pick<LandingDocumentData | ProseDocumentData, 'head' | 'liveReload'>;
    children: Snippet;
  } = $props();

  $effect(() => trackInputModality(document));
</script>

<svelte:head>
  <title>{data.head.title}</title>
  {@html data.head.tags}
  {#if data.liveReload}
    <meta name="cinder-live-reload" content="/events" />
  {/if}
  <link rel="stylesheet" href="/playground-styles/landing.css" />
</svelte:head>

<div id="shell-root">
  {@render children()}
</div>

<style>
  :global(html) {
    color-scheme: light dark;
  }

  :global(html),
  :global(body),
  :global(#app),
  #shell-root {
    height: 100%;
  }

  :global(body) {
    font-family: var(--cinder-font-sans);
    font-size: var(--cinder-text-base);
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-default);
  }

  @layer cinder.reset {
    :global(*),
    :global(*::before),
    :global(*::after) {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
  }
</style>
