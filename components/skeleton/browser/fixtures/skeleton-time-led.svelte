<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
  import { default as Skeleton } from '@lostgradient/skeleton/components/skeleton/index.ts';

  const LEADING = ['icon', 'media'] as const;
  const WIDEST = [
    { width: 350, timeColumn: 'fixed' },
    { width: 720, timeColumn: 'fixed' },
    { width: 300, timeColumn: 'widest' },
    { width: 720, timeColumn: 'widest' },
  ] as const;
  // Short enough to hold one line at every width, as a placeholder's name is drawn.
  const NAMES = ['Rooftop', 'Two Dogs'];
</script>

{#snippet glyph()}<span class="glyph"></span>{/snippet}
{#snippet image()}<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />{/snippet}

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
  <!-- COR-3637: a placeholder draws the leading slot, so its bars start where the text does: in a
       fixed row on a phone and wide, and in a `widest` list with the time above the name and
       beside it. -->
  {#each LEADING as kind (kind)}
    {#each WIDEST as { width, timeColumn } (`${width}-${timeColumn}`)}
      <div data-testid="{kind}-{timeColumn}-{width}" class="minimum width-{width}">
        <div data-testid="placeholder">
          <Skeleton
            variant="grouped"
            rows={2}
            timed
            {timeColumn}
            leading
            leadingKind={kind}
            trailing
            chevronColumn
            label="Loading places"
          />
        </div>
        <div data-testid="loaded">
          <GroupedList aria-label="{kind} {timeColumn} {width}" {timeColumn}>
            {#each NAMES as name (name)}
              <GroupedListItem
                href="/place/rooftop"
                timeWindow="4–6 pm"
                timeCaption="45 min left"
                leading={kind === 'media' ? image : glyph}
                leadingKind={kind}
              >
                {#snippet title()}{name}{/snippet}
                {#snippet subtitle()}$6 frozen drinks{/snippet}
                {#snippet trailing()}0.1 mi{/snippet}
              </GroupedListItem>
            {/each}
          </GroupedList>
        </div>
      </div>
    {/each}
    <div data-testid="{kind}-untimed" class="width-350">
      <div data-testid="placeholder">
        <Skeleton variant="grouped" rows={2} leading leadingKind={kind} label="Loading places" />
      </div>
      <div data-testid="loaded">
        <GroupedList aria-label="{kind} untimed">
          {#each NAMES as name (name)}
            <GroupedListItem leading={kind === 'media' ? image : glyph} leadingKind={kind}>
              {#snippet title()}{name}{/snippet}
              {#snippet subtitle()}$6 frozen drinks{/snippet}
            </GroupedListItem>
          {/each}
        </GroupedList>
      </div>
    </div>
  {/each}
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

  .glyph {
    display: block;
    inline-size: var(--cinder-space-4);
    block-size: var(--cinder-space-4);
  }

  /* A `widest` placeholder cannot know its list's widest text, so both take this minimum. */
  .minimum {
    --cinder-grouped-list-item-time-column-min-width: calc(var(--cinder-space-4) * 9);
  }

  .width-300 {
    inline-size: calc(var(--cinder-space-4) * 18.75);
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
