<script lang="ts">
  import { onMount } from 'svelte';
  import './theme-preview.css';

  import ThemePreviewDocument from '../../../shell-app/theme-preview-document.svelte';
  import { createEventSource } from '../../../shell-app/event-source.svelte.ts';
  import { startThemePreviewFrame } from '../../../shell-app/theme-preview-frame.ts';
  import { PUBLIC_THEME_PROPERTIES } from '../../../shell-app/theme-preview-properties.ts';
  import { ThemePreviewSceneState } from '../../../shell-app/theme-preview-scene-state.svelte.ts';

  let {
    data,
  }: {
    data: {
      liveReload: boolean;
      liveRevision: number;
      exampleVersions: Readonly<Record<string, string>>;
    };
  } = $props();
  let refreshError = $state<string | null>(null);
  const liveReloadEvents = {
    reload: () => window.location.reload(),
    'shell-reload': () => window.location.reload(),
    'refresh-error': (event: MessageEvent) => {
      const message: unknown = JSON.parse(event.data);
      refreshError = typeof message === 'string' ? message : 'The playground could not refresh.';
    },
  };

  let scene = $state<ThemePreviewSceneState>();
  /*
   * The page appears once, whole and in the theme's colors. In the builder the first message
   * carries the theme, so the page waits for it as well as for its examples: drawn earlier, it
   * showed Cinder's own colors and then the theme's, and its examples one at a time. Opened on
   * its own there is no builder and no theme to wait for.
   */
  let themed = $state(false);
  const revealed = $derived(themed && scene?.shown === true);

  onMount(() => {
    let current = new ThemePreviewSceneState(
      new URLSearchParams(window.location.search).get('scene'),
    );
    scene = current;
    themed = window.parent === window;
    const frame = startThemePreviewFrame({
      window,
      allowedProperties: PUBLIC_THEME_PROPERTIES,
      onScene: (sceneId) => {
        if (current.id !== sceneId) {
          // Each selection owns its completion, even when it replaces another loading scene.
          current = new ThemePreviewSceneState(sceneId);
          scene = current;
        }
        themed = true;
        return current.whenShown();
      },
    });
    return frame.dispose;
  });
</script>

<svelte:head>
  <link rel="stylesheet" href="/package-components/chat/chat/chat.css" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Theme preview — Cinder</title>
</svelte:head>

<div
  id="theme-preview-root"
  aria-busy={!revealed}
  {@attach createEventSource(
    () => (data.liveReload ? `/events?revision=${data.liveRevision}` : null),
    {
      events: liveReloadEvents,
    },
  )}
>
  {#if refreshError}<p role="alert">Could not refresh: {refreshError}</p>{/if}
  {#if scene !== undefined}
    {#key scene}
      <ThemePreviewDocument
        sceneId={scene.id}
        onShown={scene.show}
        exampleVersions={data.exampleVersions}
      />
    {/key}
  {/if}
  {#if !revealed}
    <!-- Over the page rather than in place of it, so the page lays out at its real width (a
         chart measures its own) while it waits. -->
    <div class="preview-cover" data-testid="preview-cover">
      <p role="status">Loading the preview</p>
    </div>
  {/if}
</div>

<style>
  #theme-preview-root {
    padding: 16px;
  }
  /* Charts measure their width while covered. Their initial layout must not animate into view. */
  #theme-preview-root[aria-busy='true'] :global(*) {
    transition: none !important;
  }
  .preview-cover {
    position: fixed;
    inset: 0;
    z-index: 1;
    display: grid;
    place-items: center;
    background-color: var(--cinder-surface-canvas);
  }
  .preview-cover p {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
</style>
