<!--
  `Carousel` and `SegmentedControl` for `unhydrated-carousel-and-segments.playwright.ts` (COR-3657):
  server HTML that opens with no script, and that `hydrate-carousel-and-segments.ts` hydrates in
  place. The first and third slides are short and the second is tall, so a row that took its height
  from a slide outside the first view would show it. The tabs' panels are the caller's own, hidden
  as the `segmented-control/tablist` example hides them.
-->
<script lang="ts">
  import { Carousel, Segment, SegmentedControl } from '@lostgradient/cinder';

  const slides = [
    { id: 'one', label: 'One' },
    { id: 'two', label: 'Two' },
    { id: 'three', label: 'Three' },
    { id: 'four', label: 'Four' },
  ];
  const carousels = [
    { name: 'single', slidesPerView: 1 },
    { name: 'multiple', slidesPerView: 2.5 },
    { name: 'automatic', slidesPerView: 'auto' },
  ] as const;

  let indexes = $state({ single: 0, multiple: 0, automatic: 0 });
  let changes = $state<{ single: number[]; multiple: number[]; automatic: number[] }>({
    single: [],
    multiple: [],
    automatic: [],
  });

  const views = [
    { value: 'editor', label: 'Editor', body: 'Editor panel.' },
    { value: 'diff', label: 'Diff', body: 'Diff panel.' },
    { value: 'summary', label: 'Summary', body: 'Summary panel.' },
  ];
  let view = $state('editor');
  let selections = $state<string[]>([]);
</script>

{#each carousels as { name, slidesPerView } (name)}
  <section data-testid={name}>
    <Carousel
      {slides}
      {slidesPerView}
      label={`${name} carousel`}
      bind:activeIndex={indexes[name]}
      onActiveIndexChange={(index) => changes[name]!.push(index)}
    >
      {#snippet slide(item)}
        <div
          style:block-size={item.id === 'two' ? '296px' : '86px'}
          style:inline-size={slidesPerView === 'auto' ? '18rem' : undefined}
        >
          <p>Slide {item.label}</p>
          {#if item.id !== 'one'}<a href={`#${name}-${item.id}`}>Open {item.label}</a>{/if}
        </div>
      {/snippet}
    </Carousel>
    <output data-testid="index">{indexes[name]}</output>
    <output data-testid="changes">{JSON.stringify(changes[name])}</output>
  </section>
{/each}

<div data-testid="tabs">
  <SegmentedControl
    id="views"
    label="Views"
    variant="tablist"
    bind:value={view}
    onValueChange={(next) => selections.push(next)}
  >
    {#each views as item (item.value)}
      <Segment id="tab-{item.value}" value={item.value} controls="panel-{item.value}">
        {item.label}
      </Segment>
    {/each}
    <Segment id="tab-none" value="none">No panel</Segment>
    <Segment id="tab-closed" value="closed" controls="panel-closed" disabled>Closed</Segment>
  </SegmentedControl>
  <div>
    {#each views as item (item.value)}
      <div
        id="panel-{item.value}"
        role="tabpanel"
        aria-labelledby="tab-{item.value}"
        hidden={view === item.value ? undefined : 'until-found'}
        onbeforematch={() => (view = item.value)}
      >
        {item.body}
      </div>
    {/each}
  </div>
  <output data-testid="selections">{JSON.stringify(selections)}</output>
</div>
