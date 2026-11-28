<script lang="ts">
  import {
    Button,
    DockedActionBar,
    GroupedList,
    GroupedListItem,
    PageHeader,
  } from '@lostgradient/cinder';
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

  <!-- A description and a subtitle keep a readable measure at 1920. -->
  <div data-testid="measure">
    <PageHeader
      title="Budget and usage"
      headingLevel={2}
      description="Sorter runs your rules against every new message. Each run spends from the daily budget, and a rule that would go over it waits until the next day starts instead of running late."
    />
    <GroupedList>
      <GroupedListItem>
        {#snippet title()}Newsletters to Reading{/snippet}
        {#snippet subtitle()}Moves every message from a sender you have marked as a newsletter into
          the Reading label, skips the inbox, and marks it read after seven days.{/snippet}
      </GroupedListItem>
    </GroupedList>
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
