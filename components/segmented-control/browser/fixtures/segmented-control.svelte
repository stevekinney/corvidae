<script lang="ts">
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import { default as Segment } from '@lostgradient/segmented-control/components/segment/index.ts';
  import { default as SegmentedControl } from '@lostgradient/segmented-control/components/segmented-control/index.ts';
  import { SvelteSet } from 'svelte/reactivity';

  type View = 'source' | 'rendered' | 'diff';
  let smValue = $state<View>('rendered');
  let mdValue = $state<View>('rendered');
  let lgValue = $state<View>('rendered');
  let toolbarValue = $state<View>('rendered');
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
  const showTouchReach = query.has('touchReach');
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
  const showDisabled = query.has('disabled');
  // COR-3624: every shape of control with a disabled option, chosen or not, for forced colors.
  const showForcedDisabled = query.has('forcedDisabled');
  // COR-3348: a control that becomes a Select in a narrow column, in either direction.
  const showOverflowSelect = query.has('overflowSelect');
  const sections = ['Design', 'Library', 'Perform', 'Pedal', 'Guide'] as const;
  let sectionValue = $state<(typeof sections)[number]>('Design');
  // COR-3617: each case drawn with `divided` unset and with it false.
  const showDivided = query.has('divided');
  const dividedCases = [
    { key: 'first', label: 'First chosen', value: 'one' },
    { key: 'last', label: 'Last chosen', value: 'three' },
    { key: 'small', label: 'Small', value: 'one', size: 'sm' },
    { key: 'large', label: 'Large', value: 'one', size: 'lg' },
    { key: 'vertical', label: 'Vertical', value: 'one', orientation: 'vertical' },
    { key: 'right-to-left', label: 'Right to left', value: 'one', direction: 'rtl' },
    { key: 'disabled', label: 'With a disabled option', value: 'one', disabled: 'two' },
  ] as const;
  const dividedPressed = new SvelteSet(['one']);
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

{#if showForcedDisabled}
  <div class="divided-columns">
    {#each [true, false] as divided (divided)}
      {@const key = divided ? 'divided' : 'undivided'}
      <div class="divided-column" data-testid={`forced-${key}`}>
        {#each [{ name: 'idle', value: 'one' }, { name: 'chosen', value: 'two' }] as choice (choice.name)}
          {#each [{ name: 'attached' }, { name: 'detached', detached: true }, { name: 'tablist', variant: 'tablist' as const }, { name: 'stacked', narrow: true }, { name: 'wholly', disabled: true }] as shape (shape.name)}
            <div class={shape.narrow ? 'narrow-column' : undefined}>
              <SegmentedControl
                id={`forced-${key}-${shape.name}-${choice.name}`}
                label={`${shape.name} ${choice.name}`}
                value={choice.value}
                detached={shape.detached ?? false}
                variant={shape.variant ?? 'radiogroup'}
                disabled={shape.disabled ?? false}
                {...divided ? {} : { divided }}
              >
                <Segment value="one">Morning</Segment>
                <Segment value="two" disabled>Afternoon</Segment>
                <Segment value="three">Evening</Segment>
              </SegmentedControl>
            </div>
          {/each}
          <SegmentedControl
            id={`forced-${key}-navigation-${choice.name}`}
            label={`navigation ${choice.name}`}
            variant="navigation"
            {...divided ? {} : { divided }}
          >
            <Segment href="#one" current={choice.value === 'one'}>Morning</Segment>
            <Segment href="#two" current={choice.value === 'two'} disabled>Afternoon</Segment>
            <Segment href="#three">Evening</Segment>
          </SegmentedControl>
        {/each}
      </div>
    {/each}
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

{#if showOverflowSelect}
  <div data-testid="overflow-select">
    <SegmentedControl
      id="overflow-select-control"
      label="Section"
      size="sm"
      overflow="select"
      bind:value={sectionValue}
    >
      {#each sections as section (section)}
        <Segment value={section}>{section}</Segment>
      {/each}
    </SegmentedControl>
  </div>
{/if}

{#if showDivided}
  <div class="divided-columns">
    {#each [true, false] as divided (divided)}
      <div class="divided-column" data-testid={divided ? 'divided' : 'undivided'}>
        {#each dividedCases as entry (entry.key)}
          <div data-case={entry.key} dir={'direction' in entry ? entry.direction : undefined}>
            <SegmentedControl
              id={`divided-${divided}-${entry.key}`}
              label={entry.label}
              value={entry.value}
              size={'size' in entry ? entry.size : 'md'}
              orientation={'orientation' in entry ? entry.orientation : 'horizontal'}
              {...divided ? {} : { divided }}
            >
              <Segment value="one">One</Segment>
              <Segment value="two" disabled={'disabled' in entry}>Two</Segment>
              <Segment value="three">Three</Segment>
            </SegmentedControl>
          </div>
        {/each}
        <div data-case="multiple">
          <SegmentedControl
            id={`divided-${divided}-multiple`}
            label="Several"
            selectionMode="multiple"
            value={dividedPressed}
            {...divided ? {} : { divided }}
          >
            <Segment value="one">One</Segment><Segment value="two">Two</Segment><Segment
              value="three">Three</Segment
            >
          </SegmentedControl>
        </div>
        <div data-case="navigation">
          <SegmentedControl
            id={`divided-${divided}-navigation`}
            label="Navigation"
            variant="navigation"
            {...divided ? {} : { divided }}
          >
            <Segment href="#one" current>One</Segment><Segment href="#two">Two</Segment><Segment
              href="#three">Three</Segment
            >
          </SegmentedControl>
        </div>
      </div>
    {/each}
  </div>
{/if}

{#if !showDivided && !showCompact && !showTouchReach && !showDisabled && !showOverflowSelect && !showForcedDisabled}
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

  .divided-columns {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--cinder-space-8);
  }

  .divided-column {
    display: grid;
    justify-items: start;
    gap: var(--cinder-space-4);
    min-inline-size: calc(var(--cinder-space-4) * 16);
  }

  /* Narrower than three words, so a radio control stacks. */
  .narrow-column {
    inline-size: var(--cinder-space-24);
  }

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
