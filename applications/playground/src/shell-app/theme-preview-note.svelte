<!--
  @component
  What the preview shows of the value being edited: a proposal or a typed value previewed, a
  value not applied yet, or what the latest edit changed. Short on a phone's strip, where it shares a line with Full
  preview; whole sentences under the wide preview and in the phone's editor sheet.
-->
<script lang="ts">
  import { EVERYTHING_PREVIEW_ID } from './theme-preview-selection.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { workbench: ThemeWorkbenchState; short: boolean };

  let { workbench, short }: Props = $props();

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
  <p class="preview__stale" data-testid="live-preview" role="status">
    {short ? 'Previewing your value' : 'Previewing your value. Press Enter or Apply to keep it.'}
  </p>
{:else if workbench.previewIsLastValid}
  <p class="preview__stale" data-testid="stale-preview" role="status">
    {short ? 'Not applied yet' : 'Not applied yet. Press Enter or Apply to see your value here.'}
  </p>
{:else if report !== null}
  <p class="preview__stale" data-testid="change-report" data-places={report.places} role="status">
    {#if report.places > 0}
      {short
        ? `Changed ${placesText(report.places)}`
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
