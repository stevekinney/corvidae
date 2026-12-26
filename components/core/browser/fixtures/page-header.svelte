<script lang="ts">
  import {
    Button,
    Breadcrumbs,
    Container,
    KeyFacts,
    Link,
    PageHeader,
    RadioGroup,
    Segment,
    SegmentedControl,
  } from '@lostgradient/cinder';
  import Share2 from '@lucide/svelte/icons/share-2';
  import { SvelteSet } from 'svelte/reactivity';

  // COR-2327 B2: a narrow header's actions beside the status (`narrowActions="beside-status"`),
  // next to the default, drawn only behind a query parameter so the default fixture, its
  // baselines and its axe sweep stay as they are.
  const narrowActions =
    new URLSearchParams(globalThis.location.search).get('narrow-actions') === '1';
  // A caption under the actions (`actionsNote`), at a wide and a narrow header width, behind its
  // own query parameter for the same reason.
  const actionsNote = new URLSearchParams(globalThis.location.search).get('actions-note') === '1';
  const actionSizes = new URLSearchParams(globalThis.location.search).get('action-sizes') === '1';
  const zoomHeading = new URLSearchParams(globalThis.location.search).get('zoom-heading') === '1';
  // COR-3592: every way a SegmentedControl marks selection, in the actions of each hero tone.
  const heroSegmented =
    new URLSearchParams(globalThis.location.search).get('hero-segmented') === '1';
  // A linked fact in the facts of each hero tone, beside one off the band.
  const heroFacts = new URLSearchParams(globalThis.location.search).get('hero-facts') === '1';
  const linkedFacts = [{ value: 'Map', href: '#map' }];
  const days = ['Today', 'Mon', 'Tue', 'Thu', 'Fri', 'Sat', 'Sun'];
  const tallTitle = new URLSearchParams(globalThis.location.search).get('tall-title') === '1';
  const long = 'Refunds waiting on your approval since the start of the autumn sale';
  const tallTitles = [
    { id: 'one-line', title: 'Approvals', titleLines: undefined },
    { id: 'one-line-clamped', title: 'Approvals', titleLines: 1 as const },
    { id: 'two-lines', title: 'Refunds waiting on your approval', titleLines: 2 as const },
    { id: 'cut-in-height', title: long, titleLines: 2 as const },
    { id: 'cut-in-width', title: long, titleLines: 1 as const },
  ];
  // COR-3604: controls with more options than a phone band can show, the chosen one at the far end.
  const segmentedOverflow =
    new URLSearchParams(globalThis.location.search).get('segmented-overflow') === '1';
  const overflowDirection = new URLSearchParams(globalThis.location.search).get('direction');
  const nights = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  let night = $state('Saturday');

  // The collapsed large title (COR-2445): the header sets `collapsed` from an IntersectionObserver
  // on its title, against the viewport, and a scroll container clips what the observer sees. So this
  // case is a short scroll container, scrolled on mount until the title has left it; the header then
  // reports itself collapsed and its sticky bar shows the title with Approve and Deny.
  let collapsedScroller: HTMLDivElement | undefined = $state();
  $effect(() => {
    collapsedScroller?.scrollTo({ top: 200 });
  });
</script>

{#if zoomHeading}
  <div data-testid="enlarged-heading" class="zoom-heading" lang="en">
    <PageHeader title="Namespaces" />
    <PageHeader title="unbrokenIdentifierForAnExtremelyLongNamespaceWithoutSpaces" />
  </div>
{:else if heroFacts}
  {#each ['accent', 'night', 'tint'] as const as tone (tone)}
    <div data-testid={`facts-${tone}`}>
      <PageHeader headingLevel={2} variant="hero" {tone} title="Studio hours">
        {#snippet facts()}<KeyFacts items={linkedFacts} />{/snippet}
      </PageHeader>
    </div>
  {/each}
  <div data-testid="facts-off-band">
    <KeyFacts items={linkedFacts} />
    <p><Link href="#map">Map</Link></p>
  </div>
{:else if tallTitle}
  <!-- COR-3646: titles shown in full and titles really cut off, for a face taller than its line. -->
  <div class="narrow-header">
    {#each tallTitles as { id, title, titleLines } (id)}
      <div data-testid={id}>
        <PageHeader headingLevel={2} {title} {...titleLines ? { titleLines } : {}} />
      </div>
    {/each}
  </div>
{:else if segmentedOverflow}
  <!-- Below a tall block, so that a script that scrolls the page to show an option is seen. -->
  <div class="scroll-spacer"></div>
  <div dir={overflowDirection === 'rtl' ? 'rtl' : undefined}>
    <PageHeader headingLevel={2} variant="hero" tone="accent" title="Happy hours">
      {#snippet actions()}
        <SegmentedControl
          id="overflow-days"
          variant="navigation"
          density="toolbar"
          label="Day"
          labelVisible={false}
        >
          {#each [...days, 'Later'] as day (day)}
            <Segment href={`#day-${day}`} current={day === 'Sun'}>{day}</Segment>
          {/each}
        </SegmentedControl>
        <SegmentedControl
          id="overflow-nights"
          density="toolbar"
          label="Night"
          labelVisible={false}
          bind:value={night}
        >
          {#each nights as name (name)}
            <Segment value={name}>{name}</Segment>
          {/each}
        </SegmentedControl>
        <SegmentedControl id="overflow-fits" value="list" label="View" labelVisible={false}>
          <Segment value="list">List</Segment>
          <Segment value="map">Map</Segment>
        </SegmentedControl>
        <Button onclick={() => (night = 'Monday')}>First night</Button>
      {/snippet}
    </PageHeader>
  </div>
  <div class="scroll-spacer"></div>
{:else if heroSegmented}
  {#each ['accent', 'night', 'tint'] as const as tone (tone)}
    <div data-testid={`segmented-${tone}`}>
      <PageHeader
        headingLevel={2}
        variant="hero"
        {tone}
        eyebrow="Denver neighborhood"
        title="Happy hours in RiNo"
        description="Breweries, rooftops and a few questionable choices, checked every week."
      >
        {#snippet actions()}
          <SegmentedControl
            id={`segmented-${tone}-days`}
            variant="navigation"
            density="toolbar"
            label="Day"
            labelVisible={false}
          >
            {#each days as day, index (day)}
              <Segment href={`#${tone}-${day}`} current={index === 0}>{day}</Segment>
            {/each}
            <!-- At the inline end, where the accent band's dot pattern is strongest. -->
            <Segment href={`#${tone}-later`} disabled>Later</Segment>
          </SegmentedControl>
          <SegmentedControl
            id={`segmented-${tone}-radio`}
            value="list"
            label="View"
            labelVisible={false}
          >
            <Segment value="list">List</Segment>
            <Segment value="map">Map</Segment>
            <Segment value="saved" disabled>Saved</Segment>
          </SegmentedControl>
          <SegmentedControl
            id={`segmented-${tone}-pressed`}
            selectionMode="multiple"
            value={new SvelteSet(['beer'])}
            label="Drinks"
            labelVisible={false}
          >
            <Segment value="beer">Beer</Segment>
            <Segment value="wine">Wine</Segment>
          </SegmentedControl>
          <SegmentedControl
            id={`segmented-${tone}-detached`}
            detached
            value="near"
            label="Distance"
            labelVisible={false}
          >
            <Segment value="near">Near</Segment>
            <Segment value="far">Far</Segment>
          </SegmentedControl>
          <SegmentedControl
            id={`segmented-${tone}-tablist`}
            variant="tablist"
            value="food"
            label="Menu"
            labelVisible={false}
          >
            <Segment value="food">Food</Segment>
            <Segment value="drink">Drink</Segment>
            <Segment value="bar" disabled>Bar</Segment>
          </SegmentedControl>
          <SegmentedControl
            id={`segmented-${tone}-off`}
            disabled
            value="on"
            label="Alerts"
            labelVisible={false}
          >
            <Segment value="on">On</Segment>
            <Segment value="off">Off</Segment>
          </SegmentedControl>
          <Button variant="primary">Reserve</Button>
          <!-- COR-3605: the radios a RadioGroup draws on the band, one empty and one chosen. -->
          <RadioGroup name={`segmented-${tone}-kind`} label="Kind" value="beer">
            <RadioGroup.Option id={`segmented-${tone}-kind-beer`} value="beer" label="Beer" />
            <RadioGroup.Option id={`segmented-${tone}-kind-wine`} value="wine" label="Wine" />
          </RadioGroup>
        {/snippet}
      </PageHeader>
    </div>
  {/each}
{:else}
  {#snippet decisionButtons()}
    <Button variant="primary">Approve</Button>
    <Button>Deny</Button>
  {/snippet}

  <!-- First on the page, so the header sits above the viewport's middle, where the observer counts a
     title as scrolled away upward. -->
  <div data-testid="large-title-collapsed" bind:this={collapsedScroller} class="collapsed-scroller">
    <PageHeader
      headingLevel={2}
      variant="large"
      title="Refund order 4471"
      description="Waiting on your approval."
      decisions={decisionButtons}
    >
      {#snippet actions()}
        <SegmentedControl
          id="large-collapsed-view"
          selectionMode="single"
          value="runs"
          label="View"
          labelVisible={false}
        >
          <Segment value="runs">Runs</Segment>
          <Segment value="calls">Calls</Segment>
        </SegmentedControl>
      {/snippet}
    </PageHeader>
    <div class="scroll-spacer"></div>
  </div>

  <div class="margin-block-start-4">
    <PageHeader title="Approvals" description="3 pending, 12 resolved" />
  </div>

  <div class="margin-block-start-4">
    <PageHeader>
      {#snippet breadcrumbs()}
        <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Schedules' }]} />
      {/snippet}
      {#snippet title()}Schedules{/snippet}
      {#snippet description()}Create and manage recurring automation schedules.{/snippet}
      {#snippet actions()}
        <Button variant="primary" size="sm" label="+ New schedule" />
      {/snippet}
    </PageHeader>
  </div>

  <!-- COR-2445 AC7: the large title at rest, and the hero on the accent and night tones, each with
     decision actions and a SegmentedControl, so the focus-ring hook of each is drawn. In a header's
     actions the control carries its label as its accessible name, not a visible "View". -->
  <div data-testid="large-title-rest" class="margin-block-start-4">
    <PageHeader
      headingLevel={2}
      variant="large"
      title="Refund order 4471"
      description="Waiting on your approval."
      decisions={decisionButtons}
    >
      {#snippet actions()}
        <SegmentedControl
          id="large-rest-view"
          selectionMode="single"
          value="runs"
          label="View"
          labelVisible={false}
        >
          <Segment value="runs">Runs</Segment>
          <Segment value="calls">Calls</Segment>
        </SegmentedControl>
      {/snippet}
    </PageHeader>
  </div>

  {#each ['accent', 'night'] as const as tone (tone)}
    <div data-testid={`hero-${tone}`} class="margin-block-start-4">
      <PageHeader
        headingLevel={2}
        variant="hero"
        {tone}
        eyebrow="Denver"
        title="Poor Decisions"
        titleSoft=", made easier"
        description="Happy hours near you, open right now."
        decisions={decisionButtons}
      >
        {#snippet actions()}
          <SegmentedControl
            id={`hero-${tone}-view`}
            selectionMode="single"
            value="runs"
            label="View"
            labelVisible={false}
          >
            <Segment value="runs">Runs</Segment>
            <Segment value="calls">Calls</Segment>
          </SegmentedControl>
        {/snippet}
      </PageHeader>
    </div>
  {/each}

  {#if narrowActions}
    {#each ['own-row', 'beside-status'] as const as placement (placement)}
      <div data-testid={`narrow-${placement}`} class="narrow-header">
        <PageHeader
          title="Please refund order 4471, it arrived damaged."
          statusPlacement="inline"
          narrowActions={placement}
        >
          {#snippet status()}Waiting on you{/snippet}
          {#snippet actions()}
            <Button variant="secondary" size="sm" label="More" />
          {/snippet}
        </PageHeader>
      </div>
    {/each}
    <!-- With no status (a chat that has not started), the actions sit beside the title. -->
    <div data-testid="narrow-beside-status-no-status" class="narrow-header">
      <PageHeader title="Hello" narrowActions="beside-status">
        {#snippet actions()}
          <Button variant="secondary" size="sm" label="More" />
        {/snippet}
      </PageHeader>
    </div>
  {/if}

  {#if actionsNote}
    {#each ['wide', 'narrow'] as const as width (width)}
      <div
        data-testid={`actions-note-${width}`}
        class={width === 'narrow' ? 'narrow-header' : 'wide-header'}
      >
        <PageHeader
          title="Release notes"
          actionsNote="Retry from this step runs on 1.2.0, like this run. Run again runs on 1.3.0, the current version."
        >
          {#snippet status()}Failed at step 2 of 4{/snippet}
          {#snippet actions()}
            <Button variant="primary" size="sm" label="Retry from this step" />
            <Button variant="secondary" size="sm" label="Run again" />
          {/snippet}
        </PageHeader>
      </div>
    {/each}
    <!-- COR-3636: each shape of actions with and without a note, at the two header widths where the
         note's column was too narrow or an empty one inset the create "+". -->
    {#snippet shareButton()}
      <Button variant="secondary" size="sm" iconOnly label="Share">
        <Share2 aria-hidden="true" />
      </Button>
    {/snippet}
    {#snippet publishButton()}<Button
        variant="secondary"
        size="sm"
        label="Publish this release"
      />{/snippet}
    {#each [760, 513] as inlineSize (inlineSize)}
      {#each ['icon', 'create', 'icon-create', 'labeled-create', 'labeled', 'long-word'] as shape (shape)}
        {#each [true, false] as noted (noted)}
          <!-- The spec sets each case's width from `data-inline-size`. -->
          <div
            data-testid={`note-${inlineSize}-${shape}-${noted ? 'with' : 'without'}`}
            data-inline-size={inlineSize}
          >
            <PageHeader
              title="Release notes for the whole of the autumn"
              {...noted
                ? {
                    actionsNote:
                      shape === 'long-word'
                        ? 'Runs build 1.3.0.20261226.abcdefghijk today.'
                        : 'Sharing sends the address of this page.',
                  }
                : {}}
              {...shape.includes('create') ? { createAction: { label: 'New release' } } : {}}
              {...shape === 'create'
                ? {}
                : { actions: shape.startsWith('labeled') ? publishButton : shareButton }}
            />
          </div>
        {/each}
      {/each}
    {/each}
  {/if}

  {#if actionSizes}
    {#each [true, false] as compact (compact)}
      <Container
        data-testid={compact ? 'compact-actions' : 'regular-actions'}
        maxWidth="narrow"
        centered={false}
        padded={false}
      >
        <PageHeader
          title="Releases"
          compactActions={compact}
          createAction={{ label: 'New release' }}
          overflow={[{ label: 'Archive' }]}
        >
          {#snippet actions()}
            <Button variant="primary" size="lg" label="Publish" />
          {/snippet}
        </PageHeader>
      </Container>
    {/each}
  {/if}
{/if}

<style>
  .zoom-heading {
    padding-inline: var(--cinder-space-3);
  }

  .collapsed-scroller {
    block-size: 12rem;
    overflow: auto;
    border: var(--cinder-border-width) solid var(--cinder-border-muted);
  }

  .scroll-spacer {
    block-size: 40rem;
  }

  /* Exercise PageHeader on both sides of its container-query breakpoint. */
  .narrow-header {
    inline-size: 20rem;
  }

  .wide-header {
    inline-size: 80rem;
  }
</style>
