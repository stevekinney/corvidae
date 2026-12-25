<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
  import { default as Skeleton } from '@lostgradient/skeleton/components/skeleton/index.ts';
</script>

<!-- COR-3558: a time-led placeholder above the list it stands for, at a phone's width and a wide
     one. -->
<div class="example-frame">
  <div data-testid="width-350" class="width-350">
    <div data-testid="placeholder">
      <Skeleton variant="grouped" rows={2} timed trailing chevronColumn label="Loading places" />
    </div>
    <div data-testid="loaded">
      <GroupedList aria-label="Open now 350">
        <GroupedListItem href="/place/rooftop" timeWindow="4–6 pm" timeCaption="45 min left">
          {#snippet title()}The Rooftop{/snippet}
          {#snippet subtitle()}$6 frozen drinks{/snippet}
          {#snippet trailing()}0.1 mi{/snippet}
        </GroupedListItem>
        <GroupedListItem href="/place/dogs" timeWindow="4–7 pm" timeCaption="1 h 45 min left">
          {#snippet title()}Two Dogs Taproom{/snippet}
          {#snippet subtitle()}$2 off all drafts{/snippet}
          {#snippet trailing()}0.3 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  </div>
  <div data-testid="undivided-350" class="width-350">
    <div data-testid="placeholder">
      <Skeleton
        variant="grouped"
        rows={2}
        timed
        trailing
        divided={false}
        chevronColumn
        label="Loading places"
      />
    </div>
    <div data-testid="loaded">
      <GroupedList aria-label="Open now, no lines" divided={false}>
        <GroupedListItem href="/place/rooftop" timeWindow="4–6 pm" timeCaption="45 min left">
          {#snippet title()}The Rooftop{/snippet}
          {#snippet subtitle()}$6 frozen drinks{/snippet}
          {#snippet trailing()}0.1 mi{/snippet}
        </GroupedListItem>
        <GroupedListItem href="/place/dogs" timeWindow="4–7 pm" timeCaption="1 h 45 min left">
          {#snippet title()}Two Dogs Taproom{/snippet}
          {#snippet subtitle()}$2 off all drafts{/snippet}
          {#snippet trailing()}0.3 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  </div>
  <div data-testid="width-720" class="width-720">
    <div data-testid="placeholder">
      <Skeleton variant="grouped" rows={2} timed trailing chevronColumn label="Loading places" />
    </div>
    <div data-testid="loaded">
      <GroupedList aria-label="Open now 720">
        <GroupedListItem href="/place/rooftop" timeWindow="4–6 pm" timeCaption="45 min left">
          {#snippet title()}The Rooftop{/snippet}
          {#snippet subtitle()}$6 frozen drinks{/snippet}
          {#snippet trailing()}0.1 mi{/snippet}
        </GroupedListItem>
        <GroupedListItem href="/place/dogs" timeWindow="4–7 pm" timeCaption="1 h 45 min left">
          {#snippet title()}Two Dogs Taproom{/snippet}
          {#snippet subtitle()}$2 off all drafts{/snippet}
          {#snippet trailing()}0.3 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  </div>
  <!-- COR-3595: a list whose rows open nowhere, in a 358px group (a phone's page). -->
  <div data-testid="open-358" class="width-358">
    <div data-testid="placeholder">
      <Skeleton variant="grouped" rows={2} timed trailing label="Loading places" />
    </div>
    <div data-testid="loaded">
      <GroupedList aria-label="Open now, nothing to open">
        <GroupedListItem timeWindow="4–6 pm" timeCaption="45 min left">
          {#snippet title()}The Rooftop{/snippet}
          {#snippet subtitle()}$6 frozen drinks{/snippet}
          {#snippet trailing()}0.1 mi{/snippet}
        </GroupedListItem>
        <GroupedListItem timeWindow="4–7 pm" timeCaption="1 h 45 min left">
          {#snippet title()}Two Dogs Taproom{/snippet}
          {#snippet subtitle()}$2 off all drafts{/snippet}
          {#snippet trailing()}0.3 mi{/snippet}
        </GroupedListItem>
      </GroupedList>
    </div>
  </div>
  <div data-testid="still-loading" class="width-350">
    <Skeleton
      variant="grouped"
      rows={2}
      timed
      trailing
      stillLoadingAfter={0}
      stillLoadingLabel="Still loading places."
      label="Loading places"
    />
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  .width-350 {
    inline-size: calc(var(--cinder-space-4) * 21.875);
  }

  .width-358 {
    inline-size: calc(var(--cinder-space-4) * 22.375);
  }

  .width-720 {
    inline-size: calc(var(--cinder-space-4) * 45);
  }
</style>
