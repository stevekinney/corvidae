<script lang="ts" module>
  export const title = 'Current item';
  export const description =
    'current marks the one linked item being viewed. It sets aria-current on the link and draws an accent outline, with no checkbox.';
</script>

<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList minColumnWidth="12rem" aria-label="Artifacts">
  <GridList.Item href="#home-page" current>
    {#snippet title()}Home page{/snippet}
    {#snippet subtitle()}Desktop, 1440 wide{/snippet}
  </GridList.Item>
  <GridList.Item href="#settings-page">
    {#snippet title()}Settings page{/snippet}
    {#snippet subtitle()}Desktop, 1440 wide{/snippet}
  </GridList.Item>
</GridList>
