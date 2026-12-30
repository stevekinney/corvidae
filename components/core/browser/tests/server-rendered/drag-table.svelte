<!--
  One carousel for every direction, alignment and number of slides in view, for
  `drag-table.playwright.ts`. The row is as wide as the window allows, up to 40rem.
-->
<script lang="ts">
  import { Carousel } from '@lostgradient/cinder';

  const slides = Array.from({ length: 7 }, (_, index) => ({
    id: `slide-${index}`,
    label: `Slide ${index + 1}`,
  }));
  const rows = (['ltr', 'rtl'] as const).flatMap((direction) =>
    (['start', 'center'] as const).flatMap((align) =>
      [1, 2, 3].map((inView) => ({ direction, align, inView })),
    ),
  );
</script>

{#each rows as { direction, align, inView } (`${direction}-${align}-${inView}`)}
  <div
    data-testid="{direction}-{align}-{inView}"
    dir={direction}
    style="max-width: 40rem; margin-inline: 0.5rem"
  >
    <Carousel {slides} {align} slidesPerView={inView} label="{direction} {align} {inView}">
      {#snippet slide(item)}
        <p style="min-height: 6rem">{item.label}</p>
      {/snippet}
    </Carousel>
  </div>
{/each}
