<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';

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

{#if !showCompact && !showDisabled}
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

  /* The spec sets each column's width to 343px (a 375px phone with 16px gutters), as DataTable's
     fit spec sets its fixture's, so the stylesheet holds no raw length. */
  .disabled-column,
  .compact-column {
    display: grid;
    gap: var(--cinder-space-4);
  }
</style>
