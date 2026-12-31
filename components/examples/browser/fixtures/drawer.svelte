<script lang="ts">
  import {
    Button,
    Checkbox,
    Combobox,
    Drawer,
    GroupedList,
    GroupedListItem,
    Select,
  } from '@lostgradient/cinder';
  import type { DrawerPlacement, DrawerSize } from '@lostgradient/cinder';
  import OverlayLayers from './overlay-layers.fixture.svelte';
  import OverlayNavigation from './overlay-navigation.fixture.svelte';
  import SmallFixes from './small-fixes.fixture.svelte';
  import TypeProperties from './type-properties.fixture.svelte';

  const showTitleSnippet = new URLSearchParams(globalThis.location.search).has('titleSnippet');
  let eventDrawerOpen = $state(false);
  let eventSheetOpen = $state(false);

  let open = $state(false);
  let triggerRef: HTMLElement | null = $state(null);
  let placement = $state<DrawerPlacement>('right');
  let size = $state<DrawerSize>('md');
  let useTriggerRef = $state(true);
  let reviewOpen = $state(false);
  let longReview = $state(false);
  let surfaceExample = $state<(typeof surfaceExamples)[number]>();
  const showReviewLayout = new URLSearchParams(globalThis.location.search).has('review-layout');
  const showSurface = new URLSearchParams(globalThis.location.search).has('surface');
  const surfaceExamples = [
    { label: 'Open inset drawer', surface: 'inset', grouped: true },
    { label: 'Open default drawer', surface: 'default', grouped: false },
    { label: 'Open default drawer with groups', surface: 'default', grouped: true },
  ] as const;
  const steps = Array.from({ length: 50 }, (_, index) => `Review step ${index + 1}`);
  const showCombobox = new URLSearchParams(globalThis.location.search).has('comboboxInside');
  let comboboxDrawerOpen = $state(false);
  const attributes = [
    { value: 'duration', label: 'Duration' },
    { value: 'namespace', label: 'Namespace' },
    { value: 'status', label: 'Status' },
    { value: 'task-queue', label: 'Task queue' },
    { value: 'workflow-id', label: 'Workflow ID' },
    { value: 'workflow-type', label: 'Workflow type' },
  ];

  const placementOptions: { value: DrawerPlacement; label: string }[] = [
    { value: 'right', label: 'right' },
    { value: 'left', label: 'left' },
    { value: 'bottom', label: 'bottom' },
  ];
  const sizeOptions: { value: DrawerSize; label: string }[] = [
    { value: 'sm', label: 'sm' },
    { value: 'md', label: 'md' },
    { value: 'lg', label: 'lg' },
    { value: 'xl', label: 'xl' },
  ];
</script>

<div class="example-frame gap-4">
  <div class="example-layout gap-4">
    <Select id="placement" bind:value={placement} options={placementOptions} label="Placement" />
    <Select id="size" bind:value={size} options={sizeOptions} label="Size" />
    <Checkbox id="use-trigger-ref" bind:checked={useTriggerRef} label="Use triggerRef" />
  </div>

  <Button
    label="Open drawer"
    onclick={(event) => {
      triggerRef = useTriggerRef ? event.currentTarget : null;
      open = true;
    }}
  />
</div>

<Drawer
  bind:open
  {placement}
  {size}
  title="Drawer panel"
  triggerRef={useTriggerRef ? triggerRef : null}
>
  <p>This is the drawer body. You can put any content here.</p>
  <p>Current settings: placement={placement}, size={size}.</p>

  {#snippet footer()}
    <div class="footer-div gap-2">
      <Button variant="secondary" label="Cancel" onclick={() => (open = false)} />
      <Button label="Confirm" onclick={() => (open = false)} />
    </div>
  {/snippet}
</Drawer>

{#if showReviewLayout}
  <div class="example-layout gap-4">
    <Button
      label="Open short review"
      onclick={() => {
        longReview = false;
        reviewOpen = true;
      }}
    />
    <Button
      label="Open long review"
      onclick={() => {
        longReview = true;
        reviewOpen = true;
      }}
    />
  </div>

  <Drawer bind:open={reviewOpen} title="Review plan" closeButtonVisible={false} fitContent>
    {#each longReview ? steps : steps.slice(0, 1) as step (step)}
      <p>{step}</p>
    {/each}
    {#snippet footer()}
      <Button label="Close review" onclick={() => (reviewOpen = false)} />
    {/snippet}
  </Drawer>
{/if}

{#if showSurface}
  <div class="example-layout gap-4">
    {#each surfaceExamples as example (example.label)}
      <Button label={example.label} onclick={() => (surfaceExample = example)} />
    {/each}
  </div>

  {#if surfaceExample}
    <Drawer
      open
      modal={false}
      placement="right"
      title="Review details"
      surface={surfaceExample.surface}
      onExitComplete={() => (surfaceExample = undefined)}
    >
      {#if surfaceExample.grouped}
        <GroupedList header="Plan steps">
          {#each steps as step (step)}
            <GroupedListItem>
              {#snippet title()}{step}{/snippet}
            </GroupedListItem>
          {/each}
        </GroupedList>
      {:else}
        {#each steps as step (step)}
          <p>{step}</p>
        {/each}
      {/if}
      {#snippet footer()}
        <Button label="Done" onclick={() => (surfaceExample = undefined)} />
      {/snippet}
    </Drawer>
  {/if}
{/if}

{#if showCombobox}
  <Button label="Open filter drawer" onclick={() => (comboboxDrawerOpen = true)} />
  <Drawer
    id="combobox-drawer"
    bind:open={comboboxDrawerOpen}
    placement="bottom"
    title="Filter executions"
  >
    <Combobox id="drawer-attribute" label="Attribute" options={attributes} sheetBelow={false} />
  </Drawer>
{/if}

{#if new URLSearchParams(globalThis.location.search).has('layers')}
  <OverlayLayers />
{/if}

{#if new URLSearchParams(globalThis.location.search).has('navigation')}
  <OverlayNavigation />
{/if}

{#if new URLSearchParams(globalThis.location.search).has('small-fixes')}
  <SmallFixes />
{/if}

{#if new URLSearchParams(globalThis.location.search).has('type-properties')}
  <TypeProperties />
{/if}

{#if showTitleSnippet}
  <div class="example-layout gap-4 margin-block-start-4">
    <Button label="Open event drawer" onclick={() => (eventDrawerOpen = true)} />
    <Button label="Open event sheet" onclick={() => (eventSheetOpen = true)} />
  </div>

  {#snippet eventTitle()}Event <code>12</code>{/snippet}

  <Drawer bind:open={eventDrawerOpen} title={eventTitle} titleText="Event 12">
    <p>The activity task completed.</p>
  </Drawer>

  <Drawer
    bind:open={eventSheetOpen}
    placement="bottom"
    detents={['peek', 'medium', 'large']}
    detent="medium"
    title={eventTitle}
    titleText="Event 12"
  >
    <p>The activity task completed.</p>
  </Drawer>
{/if}

<style>
  .example-frame {
    display: flex;
    flex-direction: column;
    max-width: 32rem;
  }

  .example-layout {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
  }

  .footer-div {
    display: flex;
  }
</style>
