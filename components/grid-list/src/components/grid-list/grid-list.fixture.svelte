<script lang="ts">
  import { default as Badge } from '@lostgradient/badge/components/badge/index.ts';
  import marketPhoto from './grid-list-market.jpg' with { type: 'file' };
  import { default as GridList } from './index.ts';

  type Props = {
    /**
     * Which cards the fixture draws: `media-bleed` (the default) sets a bleed image beside an
     * inset one, `selectable` the three places a selection box sits, `highlighted` the highlight
     * beside the selection, and `subtitle-lines` the subtitle clamp.
     */
    variant?: 'media-bleed' | 'selectable' | 'selection-reveal' | 'highlighted' | 'subtitle-lines';
  };

  let { variant = 'media-bleed' }: Props = $props();

  const longSubtitle =
    'Uploaded three days ago by the harbor team for the spring showcase, then cut down and re-uploaded with the new title card';
  const revealOnly = $derived(variant === 'selection-reveal');
  let selectedTitle = $state(false);
</script>

<div data-testid="cards">
  {#if variant === 'selectable' || revealOnly}
    <GridList minColumnWidth="12rem" aria-label="Photos">
      <GridList.Item
        selectable
        selected={revealOnly ? selectedTitle : true}
        onSelectedChange={(selected) => (selectedTitle = selected)}
        href="#sunrise"
        data-testid="title-only"
      >
        {#snippet title()}<span data-testid="title-only-title">Sunrise over the harbor</span
          >{/snippet}
        {#snippet subtitle()}<span data-testid="title-only-subtitle">12 photos</span>{/snippet}
      </GridList.Item>
      <GridList.Item selectable data-testid="inset-image-card">
        {#snippet image()}
          <div class="grid-list-fixture__media" data-testid="inset-image-card-image"></div>
        {/snippet}
        {#snippet title()}<span data-testid="inset-image-card-title">Harbor</span>{/snippet}
      </GridList.Item>
      <GridList.Item selectable mediaBleed data-testid="bleed-image-card">
        {#snippet image()}
          {#if revealOnly}
            <img
              class="grid-list-fixture__media grid-list-fixture__photo"
              src={marketPhoto}
              alt=""
            />
          {:else}
            <div class="grid-list-fixture__media" data-testid="bleed-image-card-image"></div>
          {/if}
        {/snippet}
        {#snippet title()}<span data-testid="bleed-image-card-title">Market</span>{/snippet}
      </GridList.Item>
    </GridList>
  {:else if variant === 'highlighted'}
    <GridList minColumnWidth="12rem" aria-label="Uploads">
      <GridList.Item highlighted data-testid="highlighted">
        {#snippet title()}Harbor at dusk{/snippet}
        {#snippet meta()}<Badge variant="accent">New</Badge>{/snippet}
      </GridList.Item>
      <GridList.Item selectable selected data-testid="selected">
        {#snippet title()}Sunrise{/snippet}
      </GridList.Item>
      <GridList.Item selectable selected highlighted data-testid="highlighted-selected">
        {#snippet title()}Market stalls{/snippet}
        {#snippet meta()}<Badge variant="accent">New</Badge>{/snippet}
      </GridList.Item>
      <GridList.Item data-testid="plain">
        {#snippet title()}Quiet street{/snippet}
      </GridList.Item>
    </GridList>
  {:else if variant === 'subtitle-lines'}
    <GridList minColumnWidth="12rem" aria-label="Videos">
      <GridList.Item subtitleLines={1} subtitleTooltip={longSubtitle} data-testid="clamped-to-one">
        {#snippet title()}Clamped to one line{/snippet}
        {#snippet subtitle()}{longSubtitle}{/snippet}
      </GridList.Item>
      <GridList.Item subtitleLines={2} subtitleTooltip={longSubtitle} data-testid="clamped-to-two">
        {#snippet title()}Clamped to two lines{/snippet}
        {#snippet subtitle()}{longSubtitle}{/snippet}
      </GridList.Item>
      <GridList.Item data-testid="unclamped">
        {#snippet title()}Unclamped{/snippet}
        {#snippet subtitle()}{longSubtitle}{/snippet}
      </GridList.Item>
    </GridList>
  {:else}
    <GridList minColumnWidth="12rem" aria-label="Photos">
      <GridList.Item mediaBleed data-testid="bleed">
        {#snippet image()}
          <div class="grid-list-fixture__media" data-testid="bleed-image"></div>
        {/snippet}
        {#snippet title()}<span data-testid="bleed-title">Sunrise</span>{/snippet}
      </GridList.Item>
      <GridList.Item data-testid="inset">
        {#snippet image()}
          <div class="grid-list-fixture__media" data-testid="inset-image"></div>
        {/snippet}
        {#snippet title()}<span data-testid="inset-title">Harbor</span>{/snippet}
      </GridList.Item>
    </GridList>
  {/if}
</div>

<style>
  .grid-list-fixture__media {
    aspect-ratio: 16 / 9;
    background: var(--cinder-accent-background);
  }

  .grid-list-fixture__photo {
    display: block;
    inline-size: 100%;
    object-fit: cover;
  }
</style>
