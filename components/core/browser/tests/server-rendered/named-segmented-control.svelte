<!--
  Named `SegmentedControl`s for `unhydrated-segmented-control.playwright.ts` (COR-3655): server HTML
  that opens with no script and posts its own form, and that `hydrate-named-segmented-control.ts`
  hydrates in place. The last two controls do not fit their room, so mounting draws them another way.
-->
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
  import { SvelteSet } from 'svelte/reactivity';

  const long = ['Send a webhook', 'Start a workflow', 'Notify me'];

  let view = $state('list');
  let days = $state.raw(new SvelteSet(['mon']));
  let narrow = $state('Send a webhook');
  let picked = $state('Send a webhook');
  let changes = $state<string[]>([]);
</script>

<form method="post" action="/server-rendered/named-segmented-control/save">
  <div data-testid="view">
    <SegmentedControl
      id="view"
      label="View"
      name="view"
      bind:value={view}
      onValueChange={(next) => changes.push(next)}
    >
      <Segment value="list">List</Segment>
      <Segment value="board">Board</Segment>
      <Segment value="map">Map</Segment>
      <Segment value="week" disabled>Week</Segment>
    </SegmentedControl>
  </div>

  <div data-testid="days">
    <SegmentedControl id="days" label="Days" name="days" selectionMode="multiple" bind:value={days}>
      <Segment value="mon">Monday</Segment>
      <Segment value="tue">Tuesday</Segment>
      <Segment value="wed">Wednesday</Segment>
    </SegmentedControl>
  </div>

  <div data-testid="locked">
    <SegmentedControl id="locked" label="Locked" name="locked" value="on" disabled>
      <Segment value="on">On</Segment>
      <Segment value="off">Off</Segment>
    </SegmentedControl>
  </div>

  <div data-testid="plan">
    <SegmentedControl id="plan" label="Plan" name="plan" value="old">
      <Segment value="old" disabled>Old</Segment>
      <Segment value="new">New</Segment>
    </SegmentedControl>
  </div>

  <div data-testid="unnamed">
    <SegmentedControl id="unnamed" label="Unnamed" value="list">
      <Segment value="list">List</Segment>
      <Segment value="board">Board</Segment>
      <Segment value="map">Map</Segment>
      <Segment value="week" disabled>Week</Segment>
    </SegmentedControl>
  </div>

  <SegmentedControl id="tabs" label="Panels" name="panel" variant="tablist" value="one">
    <Segment value="one">One</Segment>
    <Segment value="two">Two</Segment>
  </SegmentedControl>

  <div data-testid="narrow" style="inline-size: 11rem">
    <SegmentedControl id="narrow" label="Then" name="then" bind:value={narrow}>
      {#each long as option (option)}<Segment value={option}>{option}</Segment>{/each}
    </SegmentedControl>
  </div>

  <div data-testid="picked" style="inline-size: 11rem">
    <SegmentedControl
      id="picked"
      label="Or else"
      name="otherwise"
      overflow="select"
      bind:value={picked}
    >
      {#each long as option (option)}<Segment value={option}>{option}</Segment>{/each}
    </SegmentedControl>
  </div>

  <button type="submit">Save</button>
  <button type="reset">Reset</button>
</form>

<output data-testid="value">{view}</output>
<output data-testid="set">{Array.from(days).toSorted().join(',')}</output>
<output data-testid="changes">{JSON.stringify(changes)}</output>
