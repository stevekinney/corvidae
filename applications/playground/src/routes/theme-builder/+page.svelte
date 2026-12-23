<script module lang="ts">
  // Module evaluation and hydration otherwise share one long task. The server-rendered
  // workbench is already visible, so let the browser handle input between the two.
  if (typeof window !== 'undefined') {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
</script>

<script lang="ts">
  import { trackInputModality } from '@lostgradient/cinder';
  import { onMount } from 'svelte';
  import './theme-builder.css';

  import { filtersFromSearch } from '../../shell-app/theme-builder-catalogue.ts';
  import { ThemeBuilderController } from '../../shell-app/theme-builder-controller.svelte.ts';
  import { ThemeBuilderPersistence } from '../../shell-app/theme-builder-persistence.svelte.ts';
  import { openIndexedDbThemeStore } from '../../shell-app/theme-draft-store.ts';
  import { THEME_CHANNEL_NAME } from '../../shell-app/theme-draft-sync.ts';
  import { installThemeEvaluator } from '../../shell-app/theme-runtime-evaluator.ts';
  import { ThemeWorkbenchState } from '../../shell-app/theme-workbench-state.svelte.ts';
  import ThemeWorkbench from '../../shell-app/theme-workbench.svelte';
  import {
    createWorkerEvaluator,
    type EvaluationWorker,
  } from '../../shell-app/theme-worker-evaluator.ts';
  import type { load } from './+page.server.ts';

  let { data }: { data: ReturnType<typeof load> } = $props();
  const workbench = new ThemeWorkbenchState();
  let controller = $state<ThemeBuilderController>();

  // Without this a tap looks like the keyboard to Safari, which rings every sheet it opens.
  $effect(() => trackInputModality(document));

  onMount(() => {
    // Let the server-rendered workbench hydrate before mounting its interactive controller.
    // Both remain part of startup; yielding lets the browser respond between the two trees.
    let dispose = () => {};
    const pending = setTimeout(() => {
      const newWorker = () =>
        new Worker('/theme-builder-bundle/theme-runtime-worker.js', {
          type: 'module',
        }) as EvaluationWorker;
      // Background checks and exports have their own worker so they cannot delay an edit's preview.
      const evaluator = createWorkerEvaluator(newWorker);
      const backgroundEvaluator = createWorkerEvaluator(newWorker);
      installThemeEvaluator(backgroundEvaluator);
      workbench.setFilters(filtersFromSearch(window.location.search));
      // The preview starts in the page's own appearance; its Light and Dark control changes it after.
      if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
        workbench.setContext({ colorMode: 'dark', motion: 'default' });
      }
      controller = new ThemeBuilderController({
        workbench,
        evaluator,
        persistence: new ThemeBuilderPersistence({
          openStore: () => openIndexedDbThemeStore(globalThis.indexedDB),
          channel:
            typeof BroadcastChannel === 'function'
              ? new BroadcastChannel(THEME_CHANNEL_NAME)
              : null,
          tabId: crypto.randomUUID(),
        }),
      });

      dispose = () => {
        installThemeEvaluator(null);
        evaluator.dispose();
        backgroundEvaluator.dispose();
      };
    }, 0);
    return () => {
      clearTimeout(pending);
      dispose();
    };
  });
</script>

<svelte:head>
  <title>{data.metadata.title}</title>
  {@html data.metadata.tags}
</svelte:head>

<fieldset
  id="theme-builder-root"
  aria-labelledby="theme-builder-heading"
  disabled={controller === undefined}
>
  <ThemeWorkbench {workbench} {controller} />
</fieldset>
<noscript>The theme builder needs JavaScript.</noscript>

<style>
  fieldset {
    display: contents;
  }
</style>
