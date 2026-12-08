<script lang="ts">
  import { trackInputModality } from '@lostgradient/cinder';

  import type { LandingDocumentData } from '../../native-document-data.ts';
  import Shell from '../../shell-app/shell.svelte';

  let { data }: { data: LandingDocumentData } = $props();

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
  <Shell components={data.components} readmeHtml={data.readmeHtml} />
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
