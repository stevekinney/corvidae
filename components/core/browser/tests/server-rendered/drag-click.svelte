<!--
  Scrollers that drag with the mouse, each holding a link, a button and a disclosure, for
  `drag-click.playwright.ts`.
-->
<script lang="ts">
  import { Carousel, ScrollArea } from '@lostgradient/cinder';

  const slides = Array.from({ length: 4 }, (_, index) => ({
    id: `slide-${index}`,
    label: `Slide ${index + 1}`,
  }));
  const carousels = [
    { name: 'one', slidesPerView: 1, autoplay: false },
    { name: 'two', slidesPerView: 2, autoplay: false },
    { name: 'one-playing', slidesPerView: 1, autoplay: true },
    { name: 'two-playing', slidesPerView: 2, autoplay: true },
  ];

  /** One pixel of GIF, so an image has something to be dragged by. */
  const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';

  let clicked = $state<string[]>([]);
</script>

{#snippet targets(owner: string)}
  <p>
    <a
      href="#{owner}"
      onclick={(event) => {
        event.preventDefault();
        clicked = [...clicked, `${owner} link`];
      }}>Read more</a
    >
  </p>
  <p>
    <button type="button" onclick={() => (clicked = [...clicked, `${owner} button`])}>Add</button>
  </p>
  <!-- Narrow, so its middle is in view without the automation scrolling sideways first: WebKit
       went on scrolling the page under the press that followed. -->
  <details style="inline-size: 8rem">
    <summary>Details</summary>
    <p>More about it.</p>
  </details>
{/snippet}

<!-- What the page made draggable, and a control that is dragged itself. -->
{#snippet held(owner: string)}
  <p><a href="#{owner}" draggable="true">Move me</a></p>
  <p><img src={pixel} alt="Picture" draggable="true" width="80" height="40" /></p>
  <p><input type="range" aria-label="Level" min="0" max="100" value="20" style="width: 12rem" /></p>
{/snippet}

<p data-testid="clicked">{clicked.join(', ')}</p>

{#each carousels as carousel (carousel.name)}
  <!-- Room to the left, so a drag that ends inside a scroller stays in the window. -->
  <div data-testid={carousel.name} style="width: 40rem; margin-inline-start: 12rem">
    <Carousel
      {slides}
      label={carousel.name}
      slidesPerView={carousel.slidesPerView}
      autoplay={carousel.autoplay}
      autoplayInterval={60_000}
    >
      {#snippet slide(item)}
        {#if item.id === 'slide-0'}
          {@render targets(carousel.name)}
        {:else}
          <p style="min-height: 10rem">{item.label}</p>
          <button
            type="button"
            onclick={() => (clicked = [...clicked, `${carousel.name} ${item.label}`])}
            >Pick {item.label}</button
          >
        {/if}
      {/snippet}
    </Carousel>
  </div>
{/each}

<div data-testid="held-carousel" style="width: 40rem; margin-inline-start: 12rem">
  <Carousel {slides} label="held carousel">
    {#snippet slide(item)}
      {#if item.id === 'slide-0'}
        {@render held('carousel')}
      {:else}
        <p>{item.label}</p>
      {/if}
    {/snippet}
  </Carousel>
</div>

<div data-testid="held-area" style="width: 20rem; margin-inline-start: 12rem">
  <ScrollArea direction="horizontal" dragToScroll label="Held content">
    <div style="width: 60rem">
      {@render held('area')}
    </div>
  </ScrollArea>
</div>

<div data-testid="rtl" dir="rtl" style="width: 40rem; margin-inline-start: 12rem">
  <Carousel {slides} label="right to left">
    {#snippet slide(item)}
      <p style="min-height: 10rem">{item.label}</p>
      <button type="button" onclick={() => (clicked = [...clicked, `rtl ${item.label}`])}
        >Pick {item.label}</button
      >
    {/snippet}
  </Carousel>
</div>

<div data-testid="area" style="width: 20rem; margin-inline-start: 12rem">
  <ScrollArea direction="horizontal" dragToScroll label="Wide content">
    <div style="width: 60rem">
      {@render targets('area')}
    </div>
  </ScrollArea>
</div>

<!-- Room below, so focusing what is pressed never scrolls the page out from under the pointer. -->
<div style="height: 40rem"></div>
