<script lang="ts">
  import { default as GridList } from './index.ts';
</script>

<div class="grid-list-fixture" data-testid="cards">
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
</div>

<style>
  .grid-list-fixture {
    inline-size: 26rem;
  }

  .grid-list-fixture__media {
    block-size: 6rem;
    background: var(--cinder-accent-background);
  }
</style>
