<!--
  Time-led lists for `grouped-list-time-column.playwright.ts` (COR-3628): `timeColumn="widest"`
  beside fixed and default lists, in a narrow and a wide box, and Skeleton's timed rows.
-->
<script lang="ts">
  import { Button, GroupedList, GroupedListItem, Skeleton } from '@lostgradient/cinder';

  const { direction = 'ltr' }: { direction?: 'ltr' | 'rtl' } = $props();

  const WIDTHS = [360, 720];
  const ROWS = [
    { window: '3–6 pm', caption: '45 min left', name: 'Larimer Lantern' },
    { window: '10:30 pm–12:30 am', caption: 'starts in 4 h 45 min', name: 'Sunken Ship' },
  ];
</script>

<div dir={direction}>
  {#each WIDTHS as width (width)}
    <div style="inline-size: {width}px">
      <div data-testid="widest-{width}">
        <GroupedList aria-label="Widest {width}" timeColumn="widest">
          {#each ROWS as row (row.name)}
            <GroupedListItem href="#row" timeWindow={row.window} timeCaption={row.caption}>
              {#snippet title()}{row.name}{/snippet}
              {#snippet subtitle()}Happy hour at the bar{/snippet}
              {#snippet trailing()}1.3 mi{/snippet}
            </GroupedListItem>
          {/each}
          <!-- A leading slot, a photo, a stale age and an action must not move the names apart. -->
          <GroupedListItem timeWindow="4–7 pm" staleAge="11 wk">
            {#snippet title()}Fern and Fig{/snippet}
            {#snippet photo()}<span style="display: block; background: gray"></span>{/snippet}
            {#snippet action()}<Button size="xs" variant="ghost" label="Save" />{/snippet}
          </GroupedListItem>
          <GroupedListItem timeWindow="5–8 pm">
            {#snippet title()}Cannery Row{/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>

      <div data-testid="minimum-{width}">
        <GroupedList
          aria-label="Minimum {width}"
          timeColumn="widest"
          style="--cinder-grouped-list-item-time-column-min-width: 11rem"
        >
          <GroupedListItem timeWindow="3–6 pm">
            {#snippet title()}Larimer Lantern{/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>

      <div data-testid="nested-{width}">
        <GroupedList aria-label="Outer {width}" timeColumn="widest">
          <GroupedListItem timeWindow="10:30 pm–12:30 am">
            {#snippet title()}Outer{/snippet}
            {#snippet subtitle()}
              <GroupedList aria-label="Inner {width}">
                <GroupedListItem timeWindow="3–6 pm">
                  {#snippet title()}Inner{/snippet}
                </GroupedListItem>
              </GroupedList>
            {/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>

      <div data-testid="default-{width}">
        <GroupedList aria-label="Default {width}">
          <GroupedListItem timeWindow="3–6 pm">
            {#snippet title()}Larimer Lantern{/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>

      <div data-testid="fixed-{width}">
        <GroupedList
          aria-label="Fixed {width}"
          style="--cinder-grouped-list-item-time-column-width: 9rem"
        >
          <GroupedListItem timeWindow="3–6 pm">
            {#snippet title()}Larimer Lantern{/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>

      <!-- One-line linked rows, each mode, to sit at the same height. -->
      {#each ['widest', 'fixed'] as const as mode (mode)}
        <div data-testid="one-{mode}-{width}">
          <GroupedList aria-label="One {mode} {width}" timeColumn={mode}>
            <GroupedListItem href="#one" timeWindow="3–6 pm">
              {#snippet title()}Larimer Lantern{/snippet}
            </GroupedListItem>
            <GroupedListItem href="#two" timeWindow="3–6 pm" timeCaption="45 min left">
              {#snippet title()}Sunken Ship{/snippet}
            </GroupedListItem>
          </GroupedList>
        </div>
      {/each}

      <div data-testid="undivided-{width}">
        <GroupedList aria-label="Undivided {width}" timeColumn="widest" divided={false}>
          {#each ROWS as row (row.name)}
            <GroupedListItem timeWindow={row.window}>
              {#snippet title()}{row.name}{/snippet}
            </GroupedListItem>
          {/each}
        </GroupedList>
      </div>

      <div
        data-testid="skeleton-{width}"
        style="--cinder-grouped-list-item-time-column-min-width: 11rem"
      >
        <Skeleton variant="grouped" timed timeColumn="widest" rows={2} />
      </div>
    </div>
  {/each}
</div>
