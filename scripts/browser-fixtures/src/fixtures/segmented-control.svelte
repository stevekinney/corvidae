<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
  import { SvelteSet } from 'svelte/reactivity';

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
  const disabledAttachedValue = new SvelteSet(['one']);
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

{#if showDisabled}
  <div class="compact-column" data-testid="disabled-column">
    <SegmentedControl
      id="disabled-attached"
      label="Attached"
      selectionMode="multiple"
      value={disabledAttachedValue}
    >
      <Segment value="one">One</Segment><Segment value="two" disabled>Two</Segment><Segment
        value="three">Three</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="disabled-detached"
      label="Detached"
      detached
      selectionMode="single"
      value="one"
    >
      <Segment value="one">One</Segment><Segment value="two" disabled>Two</Segment><Segment
        value="three">Three</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="disabled-small"
      label="Small"
      size="sm"
      selectionMode="single"
      value="one"
    >
      <Segment value="one" disabled>One</Segment><Segment value="two" disabled>Two</Segment><Segment
        value="three">Three</Segment
      >
    </SegmentedControl>
    <SegmentedControl
      id="disabled-tablist"
      label="Tabs"
      variant="tablist"
      selectionMode="single"
      value="one"
    >
      <Segment value="one">One</Segment><Segment value="two" disabled>Two</Segment><Segment
        value="three">Three</Segment
      >
    </SegmentedControl>
    <SegmentedControl id="disabled-navigation" label="Navigation" variant="navigation">
      <Segment href="#one" current>One</Segment><Segment href="#two" disabled>Two</Segment><Segment
        href="#three">Three</Segment
      >
    </SegmentedControl>
    <span data-testid="disabled-following">Following content</span>
  </div>
{/if}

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

  .compact-column {
    display: grid;
    gap: var(--cinder-space-4);
    inline-size: calc(var(--cinder-space-1) * 85.75);
  }
</style>
