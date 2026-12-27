<!--
  `timeColumn="widest"` rows with a picture or a glyph and a "Save" button, in a font wider than the
  host's, and fixed and `widest` rows whose button shares the name's baseline, for
  `grouped-list-time-column.playwright.ts` (COR-3637). `verdana` draws Verdana itself; otherwise the
  text is widened with letter-spacing, since no font is committed and CI has no Verdana.
-->
<script lang="ts">
  import { Button, GroupedList, GroupedListItem } from '@lostgradient/cinder';

  const {
    verdana = false,
    spacing = '0em',
    zoom = false,
  }: { verdana?: boolean; spacing?: string; zoom?: boolean } = $props();

  const BASELINE_WIDTHS = [300, 358, 720];
</script>

{@html '<style>body { padding: 0; }</style>'}
{#if zoom}{@html '<style>html { font-size: 200%; }</style>'}{/if}
{#if verdana}
  {@html '<style>.wide-font, .wide-font * { font-family: Verdana !important; }</style>'}
{:else}
  <!-- An element rather than a string of markup, which the type check cannot read `spacing` in. -->
  <svelte:element this={"style"}
    >.wide-font, .wide-font * {`{ letter-spacing: ${spacing} !important; }`}</svelte:element
  >
{/if}

{#snippet image()}<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />{/snippet}
{#snippet glyph()}<span
    style="display: block; inline-size: 1rem; block-size: 1rem; background: gray"
  ></span>{/snippet}
{#snippet save()}<Button size="xs" variant="ghost" label="Save" />{/snippet}

<div class="wide-font">
  <span data-testid="name-width" style="font-size: 1rem; white-space: nowrap"
    >Fern and Fig Neighborhood Kitchen</span
  >

  <div class="sweep" data-testid="image-save" style="inline-size: 352px">
    <GroupedList aria-label="Image and Save" timeColumn="widest">
      <GroupedListItem leading={image} leadingKind="media" timeWindow="11 pm–2 am" action={save}>
        {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
        {#snippet subtitle()}Cans and a pairing all night long{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div class="sweep" data-testid="image-long-save" style="inline-size: 352px">
    <GroupedList aria-label="Image, a long window and Save" timeColumn="widest">
      <GroupedListItem
        leading={image}
        leadingKind="media"
        timeWindow="10:30 pm–12:30 am"
        action={save}
      >
        {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
        {#snippet subtitle()}Cans and a pairing all night long{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div class="sweep" data-testid="image-suggested" style="inline-size: 352px">
    <GroupedList aria-label="Image and Suggested" timeColumn="widest">
      <GroupedListItem leading={image} leadingKind="media" timeWindow="11 pm–2 am" suggested>
        {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div class="sweep" data-testid="image-suggested-save" style="inline-size: 352px">
    <GroupedList aria-label="Image, Suggested and Save" timeColumn="widest">
      <GroupedListItem
        leading={image}
        leadingKind="media"
        timeWindow="11 pm–2 am"
        timeCaption="starts in 4 h 45 min"
        action={save}
        suggested
      >
        {#snippet title()}Cannery Row{/snippet}
        {#snippet subtitle()}Cans and a pairing all night long{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
</div>

<!-- One button per row, at the host's own font: its label shares the name's first baseline. -->
{#each BASELINE_WIDTHS as width (width)}
  {#each ['fixed', 'widest'] as const as timeColumn (timeColumn)}
    <div data-testid="baseline-{timeColumn}-{width}" style="inline-size: {width}px">
      <GroupedList aria-label="Baseline {timeColumn} {width}" {timeColumn}>
        <GroupedListItem timeWindow="3–6 pm" action={save}>
          {#snippet title()}Cannery Row{/snippet}
          {#snippet subtitle()}Cans and a pairing all night long{/snippet}
        </GroupedListItem>
        <GroupedListItem timeWindow="3–6 pm" timeCaption="45 min left" action={save} suggested>
          {#snippet title()}Larimer Lantern{/snippet}
        </GroupedListItem>
        <GroupedListItem
          timeWindow="3–6 pm"
          leading={glyph}
          action={save}
          href="#open"
          chevron={false}
        >
          {#snippet title()}Elm Hall{/snippet}
          {#snippet trailing()}0.2 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  {/each}
{/each}
