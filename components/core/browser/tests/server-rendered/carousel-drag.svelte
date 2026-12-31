<!--
  Every layout a `Carousel` is dragged in, for `carousel-drag.playwright.ts` (COR-3701): both
  directions, both alignments, one to three slides in view. The slides differ in height, so a row
  that took its height from a slide out of view, or cut one in view, would show it. `five` starts at
  its last slide, which CSS `order` then draws first.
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

<!-- Room below, so the last row can be scrolled clear of the window's edge. -->
<div style="height: 40rem"></div>
