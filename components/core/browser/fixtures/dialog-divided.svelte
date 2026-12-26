<script lang="ts">
  import {
    Button,
    Checkbox,
    Chip,
    Drawer,
    Dropdown,
    GroupedList,
    GroupedListItem,
    Modal,
    MultiSelect,
    Popover,
    Segment,
    SegmentedControl,
    SettingRow,
    Toggle,
  } from '@lostgradient/cinder';

  // COR-3598: one Drawer and one Modal, opened with or without their rules, over a body that
  // scrolls or one that fits, holding plain text or a filter sheet's controls.
  type Kind = 'bottom' | 'side' | 'beside' | 'modal';
  const kinds: Kind[] = ['bottom', 'side', 'beside', 'modal'];

  let shown = $state<Kind>();
  let divided = $state(true);
  let long = $state(true);
  let controls = $state(false);
  let wordy = $state(false);
  let hoursOpen = $state(false);

  function show(
    kind: Kind,
    rules: boolean,
    scrolls: boolean,
    filters = false,
    longLabels = false,
  ): void {
    wordy = longLabels;
    controls = filters;
    divided = rules;
    long = scrolls;
    shown = kind;
  }

  const close = (open: boolean): void => {
    if (!open) shown = undefined;
  };
</script>

{#snippet paragraphs(count: number)}
  {#each { length: count }, index}
    <p>Filter option {index + 1}: open late, dogs welcome and a patio.</p>
  {/each}
{/snippet}

<!-- Controls that paint as positioned boxes, which a fade must cover as it does text. -->
{#snippet filters()}
  {@render paragraphs(48)}
  <GroupedList aria-label="Places">
    <GroupedListItem href="/place/ship" title={groupedTitle} trailing={groupedTrailing} />
    <GroupedListItem href="/place/pier" title={groupedTitle} trailing={groupedTrailing} />
  </GroupedList>
  <SegmentedControl id="sort" label="Sort by" value="distance">
    <Segment value="distance">Distance</Segment>
    <Segment value="price">Price</Segment>
  </SegmentedControl>
  <SettingRow id="open-now" label="Open now">
    {#snippet control()}<Toggle
        id="open-now"
        label="Open now"
        labelVisible={false}
        checked
      />{/snippet}
  </SettingRow>
  <div class="chips">
    <Chip mode="toggle" label="Patio" pressed />
    <Chip mode="toggle" label="Dogs welcome" pressed />
  </div>
  <Checkbox id="late" label="Open late" checked />
  <!-- Its clear button paints at `z-index: 2`. -->
  <MultiSelect
    id="features"
    label="Features"
    items={[{ id: 'patio', label: 'Patio' }]}
    selectedIds={['patio']}
  />
  <!-- A popover and a menu opened from the body stand above the fade. -->
  <Popover bind:open={hoursOpen} focusManagement="preserve" label="Hours">
    {#snippet trigger()}<Button
        variant="secondary"
        label="Show hours"
        onclick={() => (hoursOpen = !hoursOpen)}
      />{/snippet}
    <p>Open from noon until late.</p>
  </Popover>
  <Dropdown id="order">
    <Dropdown.Trigger>Order</Dropdown.Trigger>
    <Dropdown.Menu>
      <Dropdown.Item>Nearest first</Dropdown.Item>
      <Dropdown.Item>Cheapest first</Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
  {@render paragraphs(48)}
{/snippet}

{#snippet groupedTitle()}Sunken Ship{/snippet}
{#snippet groupedTrailing()}1.3 mi{/snippet}

{#snippet rows()}
  {#if controls}
    {@render filters()}
  {:else}
    {@render paragraphs(long ? 40 : 1)}
  {/if}
{/snippet}

{#snippet actions()}
  <Button variant="secondary" label={wordy ? 'Reset every filter to its default' : 'Reset'} />
  <Button label={wordy ? 'Show every place that matches' : 'Show places'} />
{/snippet}

<div class="example-frame">
  {#each kinds as kind (kind)}
    <Button label="Open {kind}" onclick={() => show(kind, true, true)} />
    <Button label="Open {kind} undivided" onclick={() => show(kind, false, true)} />
    <Button label="Open {kind} undivided short" onclick={() => show(kind, false, false)} />
    <Button label="Open {kind} undivided controls" onclick={() => show(kind, false, true, true)} />
    <Button label="Open {kind} divided controls" onclick={() => show(kind, true, true, true)} />
    <Button label="Open {kind} wordy" onclick={() => show(kind, true, true, false, true)} />
  {/each}
</div>

<Drawer
  open={shown !== undefined && shown !== 'modal'}
  onOpenChange={close}
  title="Filters"
  placement={shown === 'bottom' ? 'bottom' : 'right'}
  detents={shown === 'bottom' ? ['large'] : []}
  modal={shown !== 'beside'}
  {divided}
  children={rows}
  footer={actions}
/>

<Modal
  open={shown === 'modal'}
  onOpenChange={close}
  title="Filters"
  {divided}
  children={rows}
  footer={actions}
/>

<style>
  .example-frame {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }

  .chips {
    display: flex;
    gap: var(--cinder-space-2);
  }
</style>
