<script lang="ts">
  import { Button, DockedActionBar, GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<!-- 2026-11-28 design review of the Sorter boards: Cinder parts that sit together share one
     surface, one text edge and one centre line, and phone controls are drawn compact. -->
<div class="example-frame">
  <!-- The docked bar's text shares the 16px text edge of the list above it; its buttons are drawn
       at their compact size on every pointer and in a narrow bar. -->
  <div data-testid="docked-bar" class="docked-column">
    <GroupedList>
      <GroupedListItem>
        {#snippet title()}Daily budget{/snippet}
      </GroupedListItem>
    </GroupedList>
    <DockedActionBar label="Budget actions">
      <span data-testid="docked-bar-text">Two rules changed</span>
      {#snippet actions()}
        <Button variant="secondary">Discard</Button>
        <Button variant="primary">Save rules</Button>
      {/snippet}
    </DockedActionBar>
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  .docked-column {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }
</style>
