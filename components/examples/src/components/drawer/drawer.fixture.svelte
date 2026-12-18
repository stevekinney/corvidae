<script lang="ts">
  import { untrack } from 'svelte';
  import { Button } from '@lostgradient/button/components/button/index.ts';
  import { GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
  import { GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { Drawer } from '@lostgradient/drawer/components/drawer/index.ts';

  type FixtureProps = {
    open?: boolean;
    modal?: boolean;
    /** Draw a GroupedList in the panel (COR-2697: a non-modal drawer keeps the group's page edge). */
    grouped?: boolean;
  };

  let { open = true, modal = true, grouped = false }: FixtureProps = $props();
  let drawerOpen = $state(untrack(() => open));
</script>

<div class="drawer-fixture">
  <p>The page behind the drawer stays readable and interactive when the drawer is not modal.</p>

  <Drawer bind:open={drawerOpen} {modal} title="Run details" size="sm">
    <p>Status, owner, and the latest checkpoint for this run.</p>
    {#if grouped}
      <GroupedList header="Checkpoints">
        <GroupedListItem>
          {#snippet title()}Fetched the release notes{/snippet}
          {#snippet subtitle()}Completed{/snippet}
        </GroupedListItem>
        <GroupedListItem>
          {#snippet title()}Drafted the summary{/snippet}
          {#snippet subtitle()}Waiting on you{/snippet}
        </GroupedListItem>
      </GroupedList>
    {/if}

    {#snippet footer()}
      <Button variant="secondary" label="Close" onclick={() => (drawerOpen = false)} />
    {/snippet}
  </Drawer>
</div>

<style>
  .drawer-fixture {
    min-block-size: 20rem;
    padding: var(--cinder-space-4);
  }
</style>
