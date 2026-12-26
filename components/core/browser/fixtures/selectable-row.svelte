<script lang="ts">
  import { Badge, ListDetail, SelectableRow, StatusDot } from '@lostgradient/cinder';

  const showEmptySlot = new URLSearchParams(globalThis.location.search).has('emptySlot');
  const showCondensed = new URLSearchParams(globalThis.location.search).has('condensed');
  const showNarrow = new URLSearchParams(globalThis.location.search).has('narrow');
  const showTint = new URLSearchParams(globalThis.location.search).has('tint');
  const showOpens = new URLSearchParams(globalThis.location.search).has('opens');
  const showOneLine = new URLSearchParams(globalThis.location.search).has('oneLine');
  const backups = ['Nightly backup', 'Weekly backup'];
  const densities = ['condensed', 'comfortable'] as const;
  const showConditionalBadge = false;
  let showMeta = $state(false);

  let opened = $state(0);
  let renamed = $state(0);
</script>

{#if showEmptySlot}
  {#snippet title()}Nightly backup{/snippet}
  {#snippet description()}Inspect the latest run.{/snippet}
  {#snippet emptyMeta()}{/snippet}
  {#snippet conditionalMeta()}{#if showConditionalBadge}<Badge>x</Badge>{/if}{/snippet}
  {#snippet filledMeta()}<Badge>Scheduled</Badge>{/snippet}

  {#each ['button', 'link'] as form (form)}
    <div role="group" aria-label={form === 'link' ? 'With description' : 'Without description'}>
      {#each [{ name: 'empty', meta: emptyMeta }, { name: 'conditional', meta: conditionalMeta }] as { name, meta } (name)}
        {#each [{ name: 'empty', slot: meta }, { name: 'absent', slot: undefined }, { name: 'filled', slot: filledMeta }] as variant (variant.name)}
          <div data-testid={`meta-${form}-${name}-${variant.name}`}>
            <SelectableRow
              {title}
              {...form === 'link' ? { href: '/runs/1', description } : {}}
              {...variant.slot ? { meta: variant.slot } : {}}
            />
          </div>
        {/each}
      {/each}
    </div>
  {/each}

  <button type="button" data-testid="toggle-meta" onclick={() => (showMeta = !showMeta)}>
    Toggle metadata
  </button>
  <div data-testid="toggle-meta-row">
    <SelectableRow {title} {description} href="/runs/1" meta={showMeta ? filledMeta : emptyMeta} />
  </div>
{:else if showCondensed}
  <ul class="height-fixture" data-testid="row-list" aria-label="Sessions">
    {#each densities as density (density)}
      <li>
        <SelectableRow {density} selected={density === 'condensed'}>
          {#snippet title()}Nightly backup{/snippet}
        </SelectableRow>
      </li>
      <li>
        <SelectableRow {density}>
          {#snippet title()}Weekly backup{/snippet}
          {#snippet description()}Review the latest run.{/snippet}
        </SelectableRow>
      </li>
    {/each}
  </ul>
{:else if showTint}
  {#each ['bar', 'tint'] as const as selectedIndicator (selectedIndicator)}
    <div data-testid={`selected-${selectedIndicator}`}>
      <SelectableRow selected {selectedIndicator} selectedState="current">
        {#snippet title()}Nightly backup{/snippet}
      </SelectableRow>
    </div>
  {/each}
{:else if showOpens}
  <ListDetail
    items={backups}
    key={(name) => name}
    label="Backups"
    detailLabel="Backup"
    pushBelow={600}
  >
    {#snippet list(name, row)}
      <SelectableRow selected={row.selected} selectedState="current" opensDetail onclick={row.open}>
        {#snippet leading()}<Badge>1</Badge>{/snippet}
        {#snippet title()}{name}{/snippet}
        {#snippet description()}Review the latest run.{/snippet}
      </SelectableRow>
    {/snippet}
    {#snippet detail(name)}<p>{name}</p>{/snippet}
  </ListDetail>
{:else if showOneLine}
  <SelectableRow density="condensed">
    {#snippet leading()}<StatusDot
        status="success"
        label="Succeeded"
        labelVisible={false}
      />{/snippet}
    {#snippet title()}Nightly backup{/snippet}
  </SelectableRow>
{:else if showNarrow}
  <!-- A review list's row. The test gives it the width of the pane it has beside its detail. -->
  <div data-testid="narrow-pane">
    <SelectableRow layout="status">
      {#snippet title()}Refund order 4472 for $18.50?{/snippet}
      {#snippet status()}Waiting on you{/snippet}
      {#snippet time()}4:33 PM{/snippet}
      {#snippet description()}Tool approval, Tool runner{/snippet}
    </SelectableRow>
  </div>
{:else}
  <SelectableRow
    selected
    onclick={() => {
      opened += 1;
    }}
  >
    {#snippet leading()}<span aria-hidden="true">●</span>{/snippet}
    {#snippet title()}Customer onboarding workflow{/snippet}
    {#snippet description()}Inspect the active workflow execution and event history.{/snippet}
    {#snippet meta()}<strong>Running</strong> Updated 2 minutes ago{/snippet}
    {#snippet trailingActions()}
      <button type="button" onclick={() => (renamed += 1)}>Rename</button>
      <a href="https://example.com/temporal/session">Temporal Web</a>
    {/snippet}
  </SelectableRow>

  <output data-testid="selectable-row-activation-counts">
    Opened {opened} times; renamed {renamed} times.
  </output>
{/if}

<style>
  .height-fixture {
    inline-size: min(calc(var(--cinder-space-4) * 21.4375), 100%);
    padding: 0;
    list-style: none;
  }
</style>
