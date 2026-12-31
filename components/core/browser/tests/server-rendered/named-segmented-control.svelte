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
  const extras = new SvelteSet(['lid']);
  let narrow = $state('Send a webhook');
  let picked = $state('Send a webhook');
  let changes = $state<string[]>([]);
</script>

<main>
  <h1 class="cinder-sr-only">Named segmented controls</h1>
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
      <SegmentedControl
        id="days"
        label="Days"
        name="days"
        selectionMode="multiple"
        bind:value={days}
      >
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

    <div data-testid="wrong">
      <SegmentedControl
        id="wrong"
        label="Size"
        name="size"
        value="small"
        error="Small is sold out."
      >
        <Segment value="small">Small</Segment>
        <Segment value="large">Large</Segment>
      </SegmentedControl>
    </div>

    <div data-testid="wrongs">
      <SegmentedControl
        id="wrongs"
        label="Extras"
        name="extras"
        selectionMode="multiple"
        value={extras}
        error="Pick two."
      >
        <Segment value="lid" disabled>Lid</Segment>
        <Segment value="straw">Straw</Segment>
      </SegmentedControl>
    </div>

    <div data-testid="shut">
      <SegmentedControl
        id="shut"
        label="Closed"
        name="closed"
        selectionMode="multiple"
        value={extras}
        disabled
      >
        <Segment value="lid">Lid</Segment>
        <Segment value="straw">Straw</Segment>
      </SegmentedControl>
    </div>

    <button type="submit">Save</button>
    <button type="reset">Reset</button>
  </form>

  <!-- A named control beside the same one unnamed: keys, and how an option is drawn. -->
  {#each ['named', 'unnamed'] as kind (kind)}
    {@const name = (id: string) => (kind === 'named' ? { name: id } : {})}
    <div data-testid="across-{kind}">
      <SegmentedControl id="across-{kind}" label="Across, {kind}" value="one" {...name('across')}>
        {#each ['one', 'two', 'three'] as value (value)}<Segment {value}>{value}</Segment>{/each}
      </SegmentedControl>
    </div>
    <div data-testid="down-{kind}">
      <SegmentedControl
        id="down-{kind}"
        label="Down, {kind}"
        orientation="vertical"
        value="one"
        {...name('down')}
      >
        {#each ['one', 'two', 'three'] as value (value)}<Segment {value}>{value}</Segment>{/each}
      </SegmentedControl>
    </div>
    <div data-testid="wide-{kind}" style="inline-size: 14rem">
      <SegmentedControl
        id="wide-{kind}"
        label="Wide, {kind}"
        fullWidth
        detached
        value="one"
        {...name('wide')}
      >
        <Segment value="one">Only when somebody asks</Segment>
        <Segment value="two">Every time it runs</Segment>
      </SegmentedControl>
    </div>
  {/each}
</main>

<output data-testid="value">{view}</output>
<output data-testid="set">{Array.from(days).toSorted().join(',')}</output>
<output data-testid="changes">{JSON.stringify(changes)}</output>
