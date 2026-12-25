<!--
  @component
  What the preview shows of the value being edited: a proposal or a typed value previewed, a
  value not applied yet, or what the latest edit changed. Short on a phone's strip, where it lies over the
  strip's lower edge; whole sentences under the wide preview and in the phone's editor sheet.
-->
<script lang="ts">
  import { EVERYTHING_PREVIEW_ID } from './theme-preview-selection.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    /** The phone's strip has room for a few words; the phone's sheet covers the preview. */
    place: 'preview' | 'strip' | 'sheet';
  };

  let { workbench, place }: Props = $props();
  const short = $derived(place === 'strip');

  const report = $derived(workbench.shownChangeReport);
  const placesText = (count: number): string => `${count} ${count === 1 ? 'place' : 'places'}`;
</script>

<!-- A palette or preset proposal says so here, in the one bar under the preview, rather than in
     a banner that pushed the preview down above it (UX audit B6). -->
{#if workbench.proposalPreview}
  <p class="preview__stale" data-testid="proposal-preview-note" role="status">
    {short
      ? 'Previewing the proposal'
      : `Previewing the proposal in ${workbench.context.colorMode} mode. Apply saves these changes to your theme.`}
  </p>
{:else if workbench.livePreview}
  <!-- The sheet says nothing about a value not applied yet: an enabled Apply already does, and a
       line that appears mid-drag moves the control under the finger. -->
  {#if place !== 'sheet'}
    <p class="preview__stale" data-testid="live-preview" role="status">
      {#if workbench.typedValueInvalid}
        {short ? 'Not applied yet' : 'Previewing a value that is not applied yet.'}
      {:else}
        {short
          ? 'Previewing your value'
          : 'Previewing your value. Press Enter or Apply to keep it.'}
      {/if}
    </p>
  {/if}
{:else if workbench.previewIsLastValid}
  {#if place !== 'sheet'}
    <p class="preview__stale" data-testid="stale-preview" role="status">
      {short
        ? 'Not applied yet'
        : workbench.typedValueInvalid
          ? 'Not applied yet. Correct the value to see it here.'
          : 'Not applied yet. Press Enter or Apply to see your value here.'}
    </p>
  {/if}
{:else if report !== null}
  <p class="preview__stale" data-testid="change-report" data-places={report.places} role="status">
    {#if report.places > 0}
      {short
        ? `Changed ${placesText(report.places)}`
        : place === 'sheet'
          ? `Changed ${placesText(report.places)}. Close this to see the preview.`
          : `Changed ${placesText(report.places)} in the preview, outlined for a moment.`}
    {:else}
      {short
        ? 'Not shown in this view'
        : workbench.sceneId === EVERYTHING_PREVIEW_ID
          ? 'This change does not show in Everything. Choose a component above the preview to see it.'
          : 'This change does not show here. Choose Everything or another component above the preview.'}
    {/if}
  </p>
{/if}
