<script lang="ts">
  /*
   * One Cinder example in the preview frame, loaded on first show through the examples module.
   * An example that fails to load or throws while rendering is replaced by one line naming it,
   * so one broken example never blanks the rest of the preview.
   */
  import { getContext } from 'svelte';
  import {
    loadExampleDescriptions,
    loadPreviewExample,
    PREVIEW_EXAMPLE_VERSIONS,
  } from './theme-preview-examples.ts';

  type Props = {
    /** `<component>/<scenario>`. */
    id: string;
    /** Prefix for the ids the example mounts, unique on the page. */
    prefix: string;
    /** Show the example's own title above it, as a component's list of examples does. */
    titled?: boolean;
    /** An example can mount its controls before displaying its data. */
    loading?: boolean;
  };
  let { id, prefix, titled = false, loading }: Props = $props();

  const versions: () => Readonly<Record<string, string>> =
    getContext<(() => Readonly<Record<string, string>>) | undefined>(PREVIEW_EXAMPLE_VERSIONS) ??
    (() => ({}));
  const example = $derived(loadPreviewExample(id, versions()[id]));
  const title = $derived(
    titled
      ? loadExampleDescriptions(id.split('/')[0]!).then(
          (entries) => entries.find((entry) => id.endsWith(`/${entry.scenario}`))?.title,
        )
      : Promise.resolve(undefined),
  );
</script>

<div class="example" data-example={id}>
  {#await example then loaded}
    {@const Example = loaded.component}
    {#if titled}
      {#await title then label}
        <h2 class="example__title">{label ?? id}</h2>
      {:catch}
        <h2 class="example__title">{id}</h2>
        <p role="alert">The example title could not be loaded.</p>
      {/await}
    {/if}
    <svelte:boundary>
      <Example mountIdPrefix={prefix} {...loading ? { loading } : {}} />
      {#snippet failed()}
        <p class="example__problem" role="alert">The {id} example could not be shown.</p>
      {/snippet}
    </svelte:boundary>
  {:catch}
    <p class="example__problem" role="alert">The {id} example could not be loaded.</p>
  {/await}
</div>

<style>
  .example {
    display: grid;
    /* An auto column would grow to an example's own width (a 24rem card with
       max-inline-size: 100%) and scroll it sideways on a phone instead of letting it shrink. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-2);
    min-width: 0;
    overflow-x: auto;
    /* Sideways only. Left at the auto that overflow-x forces, a 1 to 13px reach below an example
       (a touch target's extension, a grid's trailing margin; blank in every example measured)
       made the box scroll vertically, with a scrollbar on a wheel and one always on a mouse. */
    overflow-y: hidden;
    /* The scroll box would clip a focus ring at its edge: keep the ring's reach inside it and
       hand it back with a matching negative margin, as Cinder's SegmentedControl does. */
    --_example-ring-room: calc(var(--cinder-ring-width) + max(var(--cinder-ring-offset), 1px));
    padding: var(--_example-ring-room);
    margin: calc(-1 * var(--_example-ring-room));
  }
  .example :global(.example-preview-row),
  .example :global(.example-preview-column) {
    display: flex;
    align-items: flex-start;
    gap: var(--cinder-space-2);
  }
  .example :global(.example-preview-row) {
    flex-wrap: wrap;
  }
  .example :global(.example-preview-column) {
    flex-direction: column;
  }
  .example__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-muted);
  }
  .example__problem {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-status-danger-text);
  }
</style>
