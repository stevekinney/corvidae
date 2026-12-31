<!--
  Every layout a `Carousel` is dragged in, for `carousel-drag.playwright.ts` (COR-3701): both
  directions, both alignments, one to three slides in view. The slides differ in height, so a row
  that took its height from a slide out of view, or cut one in view, would show it. `five` starts at
  its last slide, which CSS `order` then draws first. The rows after it are for the mount alone.
-->
<script lang="ts">
  import { Carousel } from '@lostgradient/cinder';

  const heights = [9, 11, 9, 13, 10, 12, 9];
  const seven = heights.map((height, index) => ({
    id: `slide-${index}`,
    label: `Slide ${index + 1}`,
    height,
  }));
  const five = seven.slice(0, 5);

  const layouts = (['ltr', 'rtl'] as const).flatMap((direction) =>
    (['start', 'center'] as const).flatMap((align) =>
      ([1, 2, 3] as const).map((inView) => ({ direction, align, inView })),
    ),
  );

  // One slide far taller than the rest, which narrow rows leave out of the first view.
  const withTall = (tallest: number) =>
    seven.map((item, index) => ({ ...item, height: index === tallest ? 20 : 9 }));
  const mounting = [
    { name: 'third of three', slides: withTall(2), inView: 3, first: 0 },
    { name: 'third of 2.5', slides: withTall(2), inView: 2.5, first: 0 },
    { name: 'third of four', slides: withTall(2), inView: 4, first: 0 },
    { name: 'fourth of four', slides: withTall(3), inView: 4, first: 0 },
    { name: 'fifth of five', slides: withTall(4), inView: 5, first: 0 },
    { name: 'sixth of six', slides: withTall(5), inView: 6, first: 0 },
    { name: 'seventh of seven', slides: withTall(6), inView: 7, first: 0 },
    { name: 'first beside the last', slides: withTall(0), inView: 2, first: 6 },
    { name: 'second beside the last', slides: withTall(1), inView: 3, first: 6 },
  ];

  // The slide of the row `steered`, which the page sets too, and what that row reported by itself.
  let chosen = $state(3);
  let reported = $state<number[]>([]);
  let rotating = $state(false);

  let clicked = $state<string[]>([]);
</script>

{#snippet content(item: (typeof seven)[number], owner: string, active: boolean)}
  <div style="min-block-size: {item.height}rem; border: 1px solid" data-active={active}>
    <p>{item.label}</p>
    <p>
      <a
        href="#{owner}"
        onclick={(event) => {
          event.preventDefault();
          clicked = [...clicked, `link ${item.label}`];
        }}>Read {item.label}</a
      >
    </p>
    <button type="button" onclick={() => (clicked = [...clicked, `button ${item.label}`])}>
      Pick {item.label}
    </button>
  </div>
{/snippet}

<p data-testid="clicked">{clicked.join(', ')}</p>

{#each layouts as { direction, align, inView } (`${direction}-${align}-${inView}`)}
  {const name = $derived(`${direction}-${align}-${inView}`)}
  <div data-testid={name} dir={direction}>
    <Carousel slides={seven} label={name} {align} slidesPerView={inView}>
      {#snippet slide(item, { active })}{@render content(item, name, active)}{/snippet}
    </Carousel>
  </div>
{/each}

<div data-testid="five">
  <Carousel slides={five} label="five" slidesPerView={2} activeIndex={4}>
    {#snippet slide(item, { active })}{@render content(item, 'five', active)}{/snippet}
  </Carousel>
</div>

{#each mounting as { name, slides, inView, first } (name)}
  <div data-testid={name}>
    <Carousel {slides} label={name} slidesPerView={inView} activeIndex={first}>
      {#snippet slide(item, { active })}{@render content(item, name, active)}{/snippet}
    </Carousel>
  </div>
{/each}

<div data-testid="steered">
  <Carousel
    slides={seven}
    label="steered"
    bind:activeIndex={chosen}
    autoplay={rotating}
    autoplayInterval={1500}
    onActiveIndexChange={(index) => (reported = [...reported, index + 1])}
  >
    {#snippet slide(item, { active })}{@render content(item, 'steered', active)}{/snippet}
  </Carousel>
</div>
{#each seven as item, index (item.id)}
  <button type="button" onclick={() => (chosen = index)}>Choose {item.label}</button>
{/each}
<button type="button" onclick={() => (rotating = true)}>Rotate</button>
<p data-testid="reported">{reported.join(', ')}</p>

<!-- Room below, so the last row can be scrolled clear of the window's edge. -->
<div style="height: 40rem"></div>
