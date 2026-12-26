<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
</script>

<!-- COR-3589: the time column's settings, unset and set, in a 608px and a 352px container, and a
     group with no edge beside one with the default edge. -->
{#snippet rows()}
  <GroupedListItem
    href="/place/sunken-ship"
    timeWindow="11 pm–2 am"
    timeCaption="2 h 45 min left"
    data-testid="soon"
  >
    {#snippet title()}Sunken Ship{/snippet}
    {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
    {#snippet trailing()}1.3 mi{/snippet}
  </GroupedListItem>
  <GroupedListItem
    href="/place/lantern"
    timeWindow="3–6 pm"
    timeCaption="45 min left"
    urgency="urgent"
    suggested
    data-testid="urgent"
  >
    {#snippet title()}Larimer Lantern{/snippet}
    {#snippet subtitle()}$8 classics and $6 house wine{/snippet}
    {#snippet trailing()}0.2 mi{/snippet}
  </GroupedListItem>
{/snippet}

<div class="example-frame">
  {#each ['wide', 'narrow'] as width (width)}
    <div data-testid="{width}-unset" class={width}>
      <GroupedList aria-label="Open now, {width}">{@render rows()}</GroupedList>
    </div>
    <div data-testid="{width}-set" class="{width} set">
      <GroupedList aria-label="Open now, {width}, set">{@render rows()}</GroupedList>
    </div>
    <div data-testid="{width}-example" class="{width} readme-example">
      <GroupedList aria-label="Open now, {width}, the README’s values">{@render rows()}</GroupedList
      >
    </div>
  {/each}

  <div data-testid="edgeless" class="wide">
    <GroupedList header="Open now, no edge" edged={false} onItemAdd={() => {}}>
      {@render rows()}
    </GroupedList>
  </div>
  <div data-testid="edged" class="wide">
    <GroupedList header="Open now">{@render rows()}</GroupedList>
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  .wide {
    inline-size: calc(var(--cinder-space-4) * 38);
  }

  .narrow {
    inline-size: calc(var(--cinder-space-4) * 22);
  }

  /* The README's "Time column settings" example, at the default window sizes. */
  .readme-example {
    --cinder-grouped-list-item-time-column-width: calc(var(--cinder-space-4) * 6.75);
    --cinder-grouped-list-item-time-caption-font-size: calc(var(--cinder-space-4) * 0.8125);
  }

  /* 108px, 13px, and the 19px window and 15px subtitle of the design that needs them: 104px, the
     design's own width, is 4px short of "11 pm–2 am" at 19px (COR-3608). */
  .set {
    --cinder-grouped-list-item-time-column-width: calc(var(--cinder-space-4) * 6.75);
    --cinder-grouped-list-item-time-caption-font-size: calc(var(--cinder-space-4) * 0.8125);
    --cinder-text-xl: calc(var(--cinder-space-4) * 1.1875);
    --cinder-text-sm: calc(var(--cinder-space-4) * 0.9375);
  }
</style>
