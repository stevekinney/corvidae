<script lang="ts">
  import { onMount } from 'svelte';

  import ThemePreviewDocument from '../../../shell-app/theme-preview-document.svelte';
  import { startThemePreviewFrame } from '../../../shell-app/theme-preview-frame.ts';
  import { PUBLIC_THEME_PROPERTIES } from '../../../shell-app/theme-preview-properties.ts';
  import { ThemePreviewSceneState } from '../../../shell-app/theme-preview-scene-state.svelte.ts';

  let scene = $state<ThemePreviewSceneState>();

  onMount(() => {
    const current = new ThemePreviewSceneState(
      new URLSearchParams(window.location.search).get('scene'),
    );
    scene = current;
    const frame = startThemePreviewFrame({
      window,
      allowedProperties: PUBLIC_THEME_PROPERTIES,
      onScene: (sceneId) => {
        current.id = sceneId;
      },
    });
    return frame.dispose;
  });
</script>

<svelte:head>
  <meta name="robots" content="noindex, nofollow" />
  <title>Theme preview — Cinder</title>
</svelte:head>

<div id="theme-preview-root">
  {#if scene !== undefined}
    <ThemePreviewDocument sceneId={scene.id} />
  {/if}
</div>

<style>
  #theme-preview-root {
    padding: 16px;
  }
</style>
