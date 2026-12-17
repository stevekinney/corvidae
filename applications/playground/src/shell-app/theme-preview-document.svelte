<script lang="ts">
  /*
   * The preview frame's page, drawn from trusted Cinder examples only. The id arrives from the
   * builder over the validated message channel and is resolved here again: Everything, one of
   * the scenes the checks use, or every example of one component. An id that resolves to
   * nothing shows Everything rather than anything the lists do not name.
   */
  import Example from './theme-preview-example.svelte';
  import Everything from './theme-preview-everything.svelte';
  import { previewSelectionOrEverything } from './theme-preview-selection.ts';
  import Specimens from './theme-preview-specimens.svelte';

  type Props = { sceneId: string };
  let { sceneId }: Props = $props();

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
</script>

<main class="stage" data-scene={selection.id} data-category={category}>
  {#if selection.kind === 'everything'}
    <h1 class="sr-only">Everything</h1>
    <Everything />
  {:else}
    <h1 class="scene-title">{selection.title}</h1>
    {#if selection.kind === 'component'}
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
</main>

<style>
  .stage {
    display: grid;
    gap: var(--cinder-space-4);
    min-width: 0;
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
