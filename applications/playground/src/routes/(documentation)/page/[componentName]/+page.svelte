<script lang="ts">
  import { trackInputModality } from '@lostgradient/cinder';

  import ComponentPage from '../../../../component-page.svelte';
  import { exampleLoaders } from '../../../../example-loaders.ts';
  import { isSnapshotMode, snapshotModeStyleTag } from '../../../../snapshot-mode.ts';

  import type { load } from './+page.ts';

  let { data }: { data: Awaited<ReturnType<typeof load>> } = $props();
  let mounted = $state(false);
  let snapshot = $derived(
    data.snapshot || (mounted && isSnapshotMode(new URLSearchParams(location.search))),
  );
  let preview = $derived(
    data.preview || (mounted && new URLSearchParams(location.search).get('preview') === '1'),
  );
  const loaders = $derived(exampleLoaders[data.exampleOwner ?? data.componentName]);
  const scenarioLoaders = $derived(
    loaders === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(loaders.scenarios).map(([scenario, load]) => [
            scenario,
            () =>
              load(
                data.exampleVersions?.[`${data.exampleOwner ?? data.componentName}/${scenario}`],
              ),
          ]),
        ),
  );

  $effect(() => {
    mounted = true;
    const app = document.getElementById('app');
    app?.setAttribute('data-playground-controls-hydrated', '');
    const release = trackInputModality(document);
    return () => {
      app?.removeAttribute('data-playground-controls-hydrated');
      release();
    };
  });

  $effect(() => {
    document.documentElement.toggleAttribute('data-snapshot-mode', snapshot);
    return () => document.documentElement.removeAttribute('data-snapshot-mode');
  });
</script>

<svelte:head>
  <title>{data.head.title}</title>
  {@html data.head.tags}
  {#if data.liveReload}
    <meta name="cinder-live-reload" content="/events" />
    {#if data.liveRevision !== undefined}<meta
        name="cinder-live-revision"
        content={String(data.liveRevision)}
      />{/if}
  {/if}
  <link rel="stylesheet" href="/playground-styles/documentation.css" />
  {#each data.stylesheets as href (href)}
    <link rel="stylesheet" {href} />
  {/each}
  {@html snapshotModeStyleTag(snapshot)}
</svelte:head>

{#key [data.componentName, snapshot, preview].join(':')}
  <div class:preview={snapshot || preview}>
    <ComponentPage
      componentName={data.componentName}
      documentation={data.documentation}
      documentationError={null}
      examples={data.examples}
      exampleOwner={data.exampleOwner}
      sidebarComponents={snapshot || preview ? [] : data.sidebarComponents}
      sidebarCategories={snapshot || preview ? [] : data.sidebarCategories}
      overviewComponent={snapshot || preview ? undefined : data.overviewComponent}
      loadBareComponentModule={loaders?.component}
      {scenarioLoaders}
      snapshotMode={snapshot}
      previewOnly={preview}
    />
  </div>
{/key}

<style>
  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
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

  :global(#app) {
    display: contents;
  }

  .preview {
    padding: clamp(var(--cinder-space-1), 2.5vw, var(--cinder-space-6));
  }

  @media (prefers-reduced-motion: no-preference) {
    :global(body) {
      transition:
        background 0.1s,
        color 0.1s;
    }
  }
</style>
