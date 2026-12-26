<!--
  `timeColumn="widest"` lists in narrow and middling boxes, for
  `grouped-list-time-column.playwright.ts` (COR-3628). `zoom` doubles the text size.
-->
<script lang="ts">
  import { Button, GroupedList, GroupedListItem } from '@lostgradient/cinder';

  const { zoom = false }: { zoom?: boolean } = $props();

  const WIDTHS = [288, 358, 390, 424, 480, 720];
</script>

{@html '<style>body { padding: 0; }</style>'}
{#if zoom}{@html '<style>html { font-size: 200%; }</style>'}{/if}

{#snippet square()}<span
    style="display: block; inline-size: 100%; block-size: 100%; background: gray"
  ></span>{/snippet}
{#snippet glyph()}<span
    style="display: block; inline-size: 1.25rem; block-size: 1.25rem; background: gray"
  ></span>{/snippet}

{#each WIDTHS as width (width)}
  <div style="inline-size: {width}px">
    <div data-testid="short-{width}">
      <GroupedList aria-label="Short {width}" timeColumn="widest">
        <GroupedListItem href="#a" timeWindow="3–6 pm" timeCaption="45 min left">
          {#snippet title()}Larimer Lantern{/snippet}
          {#snippet subtitle()}House wine and classics{/snippet}
        </GroupedListItem>
        <GroupedListItem timeWindow="4–7 pm">
          {#snippet title()}Cannery Row{/snippet}
          {#snippet trailing()}0.4 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
    <div data-testid="long-{width}">
      <GroupedList aria-label="Long {width}" timeColumn="widest">
        <GroupedListItem
          href="#b"
          timeWindow="10:30 pm–12:30 am"
          timeCaption="starts in 4 h 45 min"
          staleAge="11 wk"
        >
          {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
          {#snippet subtitle()}Cans and a pairing all night long{/snippet}
          {#snippet trailing()}0.2 mi{/snippet}
        </GroupedListItem>
        <GroupedListItem timeWindow="4–7 pm" suggested>
          {#snippet title()}Cannery Row{/snippet}
          {#snippet subtitle()}Cans and a pairing all night long, every night{/snippet}
          {#snippet action()}<Button size="xs" variant="ghost" label="Save" />{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
    <div data-testid="photo-{width}">
      <GroupedList aria-label="Photo {width}" timeColumn="widest">
        <GroupedListItem href="#c" timeWindow="10:30 pm–12:30 am" staleAge="11 wk">
          {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
          {#snippet subtitle()}Cans and a pairing all night long{/snippet}
          {#snippet trailing()}0.2 mi{/snippet}
          {#snippet photo()}{@render square()}{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
    <div data-testid="glyph-{width}">
      <GroupedList aria-label="Glyph {width}" timeColumn="widest">
        <GroupedListItem timeWindow="10:30 pm–12:30 am">
          {#snippet leading()}{@render glyph()}{/snippet}
          {#snippet title()}Harbor House{/snippet}
          {#snippet photo()}{@render square()}{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
    <div data-testid="minimum-{width}">
      <GroupedList
        aria-label="Minimum {width}"
        timeColumn="widest"
        style="--cinder-grouped-list-item-time-column-min-width: 12rem"
      >
        <GroupedListItem timeWindow="3–6 pm" staleAge="11 wk">
          {#snippet title()}Fern and Fig Neighborhood Kitchen{/snippet}
          {#snippet trailing()}1.3 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  </div>
{/each}
