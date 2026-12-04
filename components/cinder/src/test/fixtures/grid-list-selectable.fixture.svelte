<script lang="ts">
  import { default as GridList } from '../../components/grid-list/index.ts';

  let {
    href,
    onFirstChange = () => {},
  }: {
    href?: string;
    onFirstChange?: (selected: boolean) => void;
  } = $props();

  let firstSelected = $state(false);
  let secondSelected = $state(false);
</script>

<GridList aria-label="Photos">
  {#if href}
    <GridList.Item selectable bind:selected={firstSelected} onSelectedChange={onFirstChange} {href}>
      {#snippet title()}Sunrise{/snippet}
    </GridList.Item>
  {:else}
    <GridList.Item selectable bind:selected={firstSelected} onSelectedChange={onFirstChange}>
      {#snippet title()}Sunrise{/snippet}
    </GridList.Item>
  {/if}
  <GridList.Item selectable bind:selected={secondSelected}>
    {#snippet title()}Harbor{/snippet}
  </GridList.Item>
</GridList>
<output data-testid="first">{firstSelected}</output>
<output data-testid="second">{secondSelected}</output>
