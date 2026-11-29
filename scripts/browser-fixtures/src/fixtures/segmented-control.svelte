<script lang="ts">
  import { Button, Segment, SegmentedControl } from '@lostgradient/cinder';

  type View = 'source' | 'rendered' | 'diff';
  let smValue = $state<View>('rendered');
  let mdValue = $state<View>('rendered');
  let lgValue = $state<View>('rendered');
  let toolbarValue = $state<View>('rendered');
  let toolbarMdValue = $state<View>('rendered');
  let toolbarLgValue = $state<View>('rendered');
  const views = [
    { value: 'editor', label: 'Editor' },
    { value: 'diff', label: 'Diff' },
    { value: 'summary', label: 'Summary' },
  ] as const;
  let horizontalValue = $state<(typeof views)[number]['value']>('editor');
  let verticalValue = $state<(typeof views)[number]['value']>('editor');

  // The sections below are opt-in by query, like DataTable's `fit`, so the default fixture and its
  // baselines stay as they are.
  const query = new URLSearchParams(globalThis.location.search);
  const showCompact = query.has('compact');
  const showDisabled = query.has('disabled');
  const showTouchReach = query.has('touchReach');
  // The touch-reach section (COR-2807): five controls, each between two 24px Buttons.
  const reachControls = [
    { key: 'attached-sm', label: 'Attached sm', size: 'sm' },
    { key: 'attached-md', label: 'Attached md', size: 'md' },
    { key: 'navigation', label: 'Navigation toolbar', size: 'md' },
    { key: 'tablist', label: 'Tab list', size: 'md' },
    { key: 'detached-md', label: 'Detached md', size: 'md' },
  ] as const;
  let reachValues = $state<Record<string, string>>({
    'attached-sm': 'queued',
    'attached-md': 'queued',
    tablist: 'queued',
    'detached-md': 'queued',
  });
  // The disabled section's controls: each has one option that is disabled and a neighbour that is
  // idle, so the spec compares the two faces (COR-2853).
  let disabledAttachedValue = $state('queued');
  let disabledDetachedValue = $state('queued');
  let disabledSelectedValue = $state('paused');
  let disabledTabValue = $state('queued');
  const disabledNavigationHrefs = ['#queued', '#paused', '#done'] as const;
  // The run page's six tabs (COR-2794).
  const runTabs = [
    { href: '#run-now', label: 'Now' },
    { href: '#run-history', label: 'History' },
    { href: '#run-failure', label: 'Failure' },
    { href: '#run-messages', label: 'Messages' },
    { href: '#run-payloads', label: 'Payloads' },
    { href: '#run-actions', label: 'Actions' },
  ] as const;
</script>

{#if showCompact}
  <!-- A 343px column: a 375px phone with 16px gutters. -->
  <div class="compact-column" data-testid="compact-column">
    <SegmentedControl
      id="segmented-compact"
      variant="navigation"
      density="toolbar"
      spacing="compact"
      label="Run sections, compact"
    >
      {#each runTabs as tab, index (tab.href)}
        <Segment href={tab.href} current={index === 0}>{tab.label}</Segment>
      {/each}
    </SegmentedControl>
    <SegmentedControl
      id="segmented-default-spacing"
      variant="navigation"
      density="toolbar"
      label="Run sections, default"
    >
      {#each runTabs as tab, index (tab.href)}
        <Segment href={tab.href} current={index === 0}>{tab.label}</Segment>
      {/each}
    </SegmentedControl>
  </div>
{/if}

{#if showDisabled}
  <!-- A 343px column: a 375px phone with 16px gutters. -->
  <div class="disabled-column" data-testid="disabled-column">
    <SegmentedControl
      id="segmented-disabled-attached-md"
      selectionMode="single"
      bind:value={disabledAttachedValue}
      label="Attached md, a native-disabled option in the middle"
    >
      <Segment value="queued">Queued</Segment><Segment value="paused" disabled>Paused</Segment
      ><Segment value="done">Done</Segment>
    </SegmentedControl>
    <SegmentedControl
      id="segmented-disabled-detached-md"
      detached
      selectionMode="single"
      bind:value={disabledDetachedValue}
      label="Detached md, a disabled option"
    >
      <Segment value="queued">Queued</Segment><Segment value="paused" disabled>Paused</Segment
      ><Segment value="done">Done</Segment>
    </SegmentedControl>
    <SegmentedControl
      id="segmented-disabled-attached-sm"
      size="sm"
      selectionMode="single"
      bind:value={disabledSelectedValue}
      label="Attached sm, a disabled option and a disabled selected option"
    >
      <Segment value="queued">Queued</Segment><Segment value="paused" disabled>Paused</Segment
      ><Segment value="done" disabled>Done</Segment><Segment value="failed">Failed</Segment>
    </SegmentedControl>
    <SegmentedControl
      id="segmented-disabled-tablist"
      variant="tablist"
      selectionMode="single"
      bind:value={disabledTabValue}
      label="Tab list, a disabled tab"
    >
      <Segment value="queued">Queued</Segment><Segment value="paused" disabled>Paused</Segment
      ><Segment value="done">Done</Segment>
    </SegmentedControl>
    <SegmentedControl
      id="segmented-disabled-navigation"
      variant="navigation"
      label="Navigation, a disabled option"
    >
      <Segment href={disabledNavigationHrefs[0]} current>Queued</Segment><Segment
        href={disabledNavigationHrefs[1]}
        disabled>Paused</Segment
      ><Segment href={disabledNavigationHrefs[2]}>Done</Segment>
    </SegmentedControl>
  </div>
{/if}

{#if showTouchReach}
  <!-- Each 343px column holds a 24px Button, 8px of space, the control, 8px of space, a 24px
       Button. A Button's own 44px hit area reaches 10px past its face and, being later in the
       document, would win the press where it overlaps a control's, so each Button sits clear of the
       options the spec presses: at the end of the column, or centred over the wide toolbar control. -->
  <div class="reach-columns" data-testid="touch-reach">
    {#each reachControls as control (control.key)}
      <div class="reach-column" data-testid={`reach-${control.key}`}>
        <div
          class={control.key === 'navigation' ? 'reach-neighbour-centre' : 'reach-neighbour-end'}
        >
          <Button size="xs" variant="secondary">Before</Button>
        </div>
        {#if control.key === 'navigation'}
          <SegmentedControl
            id={`reach-${control.key}`}
            variant="navigation"
            density="toolbar"
            label={control.label}
          >
            {#each runTabs as tab, index (tab.href)}
              <Segment href={tab.href} current={index === 0}>{tab.label}</Segment>
            {/each}
          </SegmentedControl>
        {:else}
          <SegmentedControl
            id={`reach-${control.key}`}
            size={control.size}
            detached={control.key === 'detached-md'}
            variant={control.key === 'tablist' ? 'tablist' : 'radiogroup'}
            selectionMode="single"
            bind:value={reachValues[control.key]}
            label={control.label}
          >
            <Segment value="queued">Queued</Segment><Segment value="paused">Paused</Segment><Segment
              value="done">Done</Segment
            >
          </SegmentedControl>
        {/if}
        <div
          class={control.key === 'navigation' ? 'reach-neighbour-centre' : 'reach-neighbour-end'}
        >
          <Button size="xs" variant="secondary">After</Button>
        </div>
      </div>
    {/each}
  </div>
{/if}

{#if !showCompact && !showDisabled && !showTouchReach}
  <div class="example-grid gap-4">
    <SegmentedControl
      id="segmented-sizing-sm"
      size="sm"
      selectionMode="single"
      bind:value={smValue}
      label="size=sm"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="segmented-sizing-md"
      size="md"
      selectionMode="single"
      bind:value={mdValue}
      label="size=md"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="segmented-sizing-lg"
      size="lg"
      selectionMode="single"
      bind:value={lgValue}
      label="size=lg"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="segmented-sizing-toolbar"
      density="toolbar"
      selectionMode="single"
      bind:value={toolbarValue}
      label="density=toolbar"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="segmented-sizing-toolbar-md"
      size="md"
      density="toolbar"
      selectionMode="single"
      bind:value={toolbarMdValue}
      label="density=toolbar + size=md"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="segmented-sizing-toolbar-lg"
      size="lg"
      density="toolbar"
      selectionMode="single"
      bind:value={toolbarLgValue}
      label="density=toolbar + size=lg"
    >
      <Segment value="source">Source</Segment><Segment value="rendered">Rendered</Segment><Segment
        value="diff"
        disabled>Diff</Segment
      >
    </SegmentedControl>

    <SegmentedControl
      id="segmented-tablist-horizontal"
      variant="tablist"
      selectionMode="single"
      bind:value={horizontalValue}
      label="Review view"
    >
      {#each views as view (view.value)}
        <Segment id={`segmented-tablist-${view.value}-tab`} value={view.value}>{view.label}</Segment
        >
      {/each}
    </SegmentedControl>
    <SegmentedControl
      id="segmented-tablist-vertical"
      variant="tablist"
      orientation="vertical"
      selectionMode="single"
      bind:value={verticalValue}
      label="Review view (vertical)"
    >
      {#each views as view (view.value)}
        <Segment id={`segmented-tablist-v-${view.value}-tab`} value={view.value}
          >{view.label}</Segment
        >
      {/each}
    </SegmentedControl>
  </div>
{/if}

<style>
  .example-grid {
    display: grid;
    justify-items: start;
  }

  /* Each column is 343px, a 375px phone with 16px gutters: 85.75 steps of the 4px space-1 token. */
  .disabled-column,
  .compact-column {
    display: grid;
    gap: var(--cinder-space-4);
    inline-size: calc(var(--cinder-space-1) * 85.75);
  }

  .reach-columns {
    display: grid;
    gap: var(--cinder-space-6);
    justify-items: start;
  }

  .reach-column {
    display: grid;
    gap: var(--cinder-space-2);
    justify-items: start;
    inline-size: calc(var(--cinder-space-1) * 85.75);
  }

  .reach-neighbour-end {
    justify-self: end;
  }

  .reach-neighbour-centre {
    justify-self: center;
  }
</style>
