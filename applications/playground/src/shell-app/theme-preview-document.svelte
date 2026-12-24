<script lang="ts">
  /*
   * The preview frame's page, drawn from trusted Cinder examples only. The id arrives from the
   * builder over the validated message channel and is resolved here again: Everything, one of
   * the scenes the checks use, or every example of one component. An id that resolves to
   * nothing shows Everything rather than anything the lists do not name.
   */
  import { setContext, tick } from 'svelte';

  import ChatPreview from './chat-preview.svelte';
  import Example from './theme-preview-example.svelte';
  import Everything, { EVERYTHING_EXAMPLES } from './theme-preview-everything.svelte';
  import {
    loadPreviewComponent,
    loadPreviewExample,
    loadExampleDescriptions,
    previewComponentMatrix,
    PREVIEW_EXAMPLE_VERSIONS,
  } from './theme-preview-examples.ts';
  import Matrix from './theme-preview-matrix.svelte';
  import { previewSelectionOrEverything } from './theme-preview-selection.ts';
  import Specimens from './theme-preview-specimens.svelte';

  type Props = {
    sceneId: string;
    /** Called once the selection's examples have loaded and the page shows them all. */
    onShown?: (() => void) | undefined;
    exampleVersions: Readonly<Record<string, string>>;
  };
  let { sceneId, onShown, exampleVersions }: Props = $props();
  setContext(PREVIEW_EXAMPLE_VERSIONS, () => exampleVersions);

  const selection = $derived(previewSelectionOrEverything(sceneId));
  const category = $derived(
    selection.kind === 'scene'
      ? selection.scene.category
      : selection.kind === 'component'
        ? 'Component'
        : 'Everything',
  );
  // The settings form comes first, then the summary; the overlay actions close the page.
  const FORM_EXAMPLES = ['input/basic', 'select/basic', 'checkbox/basic', 'button/variants'];
  const SUMMARY_EXAMPLES = ['callout/variants', 'table/basic', 'line-chart/multi-series'];
  const OVERLAY_EXAMPLES = ['modal/with-form', 'popover/basic'];
  const applicationGroups = [
    { id: 'settings', title: 'Settings', examples: FORM_EXAMPLES },
    { id: 'summary', title: 'Summary', examples: SUMMARY_EXAMPLES },
  ];
  const prefixOf = (group: string, exampleId: string): string =>
    `preview-${group}-${exampleId.replace('/', '-')}`;

  /*
   * Every example the selection shows. The page waits for all of them and then appears whole:
   * each example loads on its own, so drawing them as they arrived built the page piece by piece,
   * in no set order, pushing what was already there down the frame.
   */
  const exampleIds = $derived.by((): readonly string[] => {
    if (selection.kind === 'everything') return Object.values(EVERYTHING_EXAMPLES).flat();
    if (selection.kind === 'component') {
      const { name, scenarios } = selection.component;
      if (name === 'chat') return EVERYTHING_EXAMPLES.chat;
      return scenarios.map((scenario) => `${name}/${scenario}`);
    }
    if (selection.id === 'foundations/specimens') return [];
    if (selection.scene.category === 'Application') {
      return [...FORM_EXAMPLES, ...SUMMARY_EXAMPLES, ...OVERLAY_EXAMPLES];
    }
    return selection.scene.examples;
  });
  const matrix = $derived(
    selection.kind === 'component' ? previewComponentMatrix(selection.component.name) : null,
  );
  const chatStates = $derived(
    exampleIds.some((id) => id.startsWith('chat/'))
      ? loadExampleDescriptions('chat').then((states) =>
          states.toSorted((left, right) =>
            left.scenario < right.scenario ? -1 : left.scenario > right.scenario ? 1 : 0,
          ),
        )
      : Promise.resolve([]),
  );
  // Settled, not all: an example that fails shows its own one-line problem in place.
  const loaded = $derived(
    Promise.allSettled([
      ...exampleIds.map((id) => loadPreviewExample(id, exampleVersions[id])),
      chatStates,
      ...(selection.kind === 'component' && selection.component.name !== 'chat'
        ? [loadExampleDescriptions(selection.component.name)]
        : []),
      ...(matrix !== null && selection.kind === 'component'
        ? [loadPreviewComponent(selection.component.name)]
        : []),
    ]),
  );

  $effect(() => {
    const current = loaded;
    const isEverything = selection.kind === 'everything';
    let live = true;
    void (async () => {
      await current;
      // After the examples' own blocks have drawn from the same loads.
      await tick();
      if (live && !isEverything) onShown?.();
    })();
    return () => {
      live = false;
    };
  });
</script>

{#snippet chat(phase: 'picker' | 'composer' | 'conversation')}
  {#await chatStates then states}
    <ChatPreview examples={states}>
      {#snippet children(scenario)}
        {#if phase !== 'picker'}
          <Example
            id={`chat/${scenario}`}
            prefix={`preview-chat-${scenario}`}
            loading={phase === 'composer'}
          />
        {/if}
      {/snippet}
    </ChatPreview>
  {:catch}
    <p role="alert">Chat examples could not be loaded.</p>
  {/await}
{/snippet}

<main class="stage" data-scene={selection.id} data-category={category}>
  {#await loaded}
    <p class="stage__loading" role="status">Loading the examples</p>
  {:then}
    {#if selection.kind === 'everything'}
      <h1 class="sr-only">Everything</h1>
      <Everything {chat} {onShown} />
    {:else}
      <h1 class="scene-title">{selection.title}</h1>
      {#if selection.id === 'component:chat'}
        {@render chat('conversation')}
      {:else if selection.kind === 'component'}
        {#if matrix !== null}
          <Matrix
            name={selection.component.name}
            {matrix}
            prefix={`preview-matrix-${selection.component.name}`}
          />
        {/if}
        {#each selection.component.scenarios as scenario (scenario)}
          {@const exampleId = `${selection.component.name}/${scenario}`}
          <Example id={exampleId} prefix={prefixOf('component', exampleId)} titled />
        {/each}
      {:else if selection.id === 'foundations/specimens'}
        <Specimens />
      {:else if selection.scene.category === 'Application'}
        <div class="application">
          {#each applicationGroups as group (group.id)}
            <section class="application__group" aria-labelledby={`application-${group.id}`}>
              <h2 id={`application-${group.id}`}>{group.title}</h2>
              {#each group.examples as exampleId (exampleId)}
                <Example id={exampleId} prefix={prefixOf(group.id, exampleId)} />
              {/each}
            </section>
          {/each}
        </div>
        <section class="application__overlays" aria-labelledby="application-overlays">
          <h2 id="application-overlays">Actions</h2>
          <div class="overlay-row">
            {#each OVERLAY_EXAMPLES as exampleId (exampleId)}
              <Example id={exampleId} prefix={prefixOf('overlay', exampleId)} />
            {/each}
          </div>
        </section>
      {:else}
        {#each selection.scene.examples as exampleId (exampleId)}
          <Example id={exampleId} prefix={`preview-${exampleId.replace('/', '-')}`} />
        {/each}
      {/if}
    {/if}
  {/await}
</main>

<style>
  .stage {
    display: grid;
    gap: var(--cinder-space-4);
    min-width: 0;
  }
  /*
   * The phone's strip is a few lines tall and cuts through whatever comes next, so its last
   * lines fade into the page. The query is on the frame's own height: the strip is at most 11rem.
   */
  @media (max-height: 11.5rem) {
    .stage::after {
      content: '';
      position: fixed;
      inset-inline: 0;
      inset-block-end: 0;
      block-size: var(--cinder-space-8);
      background: linear-gradient(transparent, var(--cinder-surface-canvas));
      pointer-events: none;
    }
  }
  .stage__loading {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .scene-title {
    margin: 0;
    font-size: var(--cinder-text-lg);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-default);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .application,
  .application__overlays {
    min-width: 0;
  }
  .application {
    display: grid;
    /* minmax(0, 1fr), not 1fr: a bare 1fr track will not shrink below its widest example. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-4);
  }
  .application__group {
    display: grid;
    gap: var(--cinder-space-4);
    align-content: start;
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-muted);
  }
  .overlay-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-4);
  }
  /* Equal columns from 768px of preview width; below that the form stacks before the summary. */
  @media (min-width: 768px) {
    .application {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
  }
</style>
