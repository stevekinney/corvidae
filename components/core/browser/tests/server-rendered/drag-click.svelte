<!--
  Scrollers that drag with the mouse, each holding a link, a button and a disclosure, for
  `drag-click.playwright.ts`.
-->
<script lang="ts">
  import {
    Carousel,
    ColorPicker,
    DataGrid,
    ImageCompare,
    ScrollArea,
    ZoomPanViewer,
  } from '@lostgradient/cinder';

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

  const picture = (fill: string) => ({
    src: `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120"><rect width="400" height="120" fill="${fill}"/></svg>`,
    alt: fill,
    label: fill,
  });
  const widgets = ['compare', 'picker', 'hue', 'viewer', 'grid', 'own'] as const;
  type Widget = (typeof widgets)[number];
  /** The page's own slider, per scroller: where its thumb is, and whether it is held. */
  let own = $state<Record<string, number>>({});
  let held_slider = $state<string>();

  function follow(owner: string, event: PointerEvent & { currentTarget: HTMLElement }) {
    own[owner] = Math.round(event.clientX - event.currentTarget.getBoundingClientRect().x);
  }
  const tall = Array.from({ length: 6 }, (_, index) => ({
    id: `tall-${index}`,
    label: `Slide ${index + 1}`,
  }));
  const seven = Array.from({ length: 7 }, (_, index) => ({
    id: `rtl-${index}`,
    label: `Slide ${index + 1}`,
  }));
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
  <p><img src={pixel} alt="Sunset" draggable="true" width="80" height="40" /></p>
  <p><input type="range" aria-label="Level" min="0" max="100" value="20" style="width: 12rem" /></p>
{/snippet}

<!-- The widgets that drag themselves. -->
{#snippet widget(kind: Widget, owner: string)}
  <div style="width: 24rem">
    {#if kind === 'compare'}
      <ImageCompare mode="wipe" before={picture('teal')} after={picture('plum')} />
    {:else if kind === 'picker' || kind === 'hue'}
      <ColorPicker label="Color" value="#804040" />
    {:else if kind === 'viewer'}
      <ZoomPanViewer aria-label="Diagram">
        <div data-testid="diagram" style="width: 10rem; height: 6rem">Diagram</div>
      </ZoomPanViewer>
    {:else if kind === 'grid'}
      <DataGrid
        aria-label="People"
        resizableColumns
        columns={[{ key: 'name', header: 'Name' }]}
        rows={[{ name: 'Ada' }]}
        getRowId={(row) => row.name}
      />
    {:else}
      <div
        role="slider"
        aria-label="Own"
        aria-valuenow={own[owner] ?? 0}
        aria-valuemin="0"
        aria-valuemax="300"
        tabindex="0"
        style="width: 300px; height: 24px; background: silver"
        onpointerdown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          held_slider = owner;
          follow(owner, event);
        }}
        onpointermove={(event) => held_slider === owner && follow(owner, event)}
        onpointerup={() => (held_slider = undefined)}
        onlostpointercapture={() => (held_slider = undefined)}
      >
        <span
          data-testid="thumb"
          style="display: block; width: 2px; height: 24px; background: black; margin-left: {own[
            owner
          ] ?? 0}px"
        ></span>
      </div>
    {/if}
  </div>
{/snippet}

{#each widgets as kind (kind)}
  <div data-testid="carousel-{kind}" style="width: 40rem; margin-inline-start: 12rem">
    <Carousel {slides} label="{kind} carousel">
      {#snippet slide(item)}
        {#if item.id === 'slide-0'}
          {@render widget(kind, `carousel-${kind}`)}
        {:else}
          <p>{item.label}</p>
        {/if}
      {/snippet}
    </Carousel>
  </div>
  <div data-testid="area-{kind}" style="width: 30rem; margin-inline-start: 12rem">
    <ScrollArea direction="horizontal" dragToScroll label="{kind} area">
      <div style="width: 60rem">
        {@render widget(kind, `area-${kind}`)}
      </div>
    </ScrollArea>
  </div>
{/each}

<div data-testid="tall" style="width: 40rem; margin-inline-start: 12rem">
  <Carousel slides={tall} label="one tall slide">
    {#snippet slide(item)}
      <p style="min-height: {item.id === 'tall-4' ? 25 : 10}rem">{item.label}</p>
    {/snippet}
  </Carousel>
</div>

{#each [1, 2, 3] as inView (inView)}
  <div data-testid="rtl-{inView}" dir="rtl" style="width: 40rem; margin-inline-start: 12rem">
    <Carousel slides={seven} label="right to left, {inView} in view" slidesPerView={inView}>
      {#snippet slide(item)}
        <p style="min-height: 10rem">{item.label}</p>
      {/snippet}
    </Carousel>
  </div>
{/each}

{#each ['ltr', 'rtl'] as const as direction (direction)}
  <div
    data-testid="centred-{direction}"
    dir={direction}
    style="width: 40rem; margin-inline-start: 12rem"
  >
    <Carousel slides={seven} label="centered {direction}" align="center" slidesPerView={3}>
      {#snippet slide(item)}
        <p style="min-height: 10rem">{item.label}</p>
      {/snippet}
    </Carousel>
  </div>
{/each}

<div data-testid="centred-pair" style="width: 40rem; margin-inline-start: 12rem">
  <Carousel slides={seven} label="centered pair" align="center" slidesPerView={2}>
    {#snippet slide(item)}
      <p style="min-height: 10rem; border: 1px solid">{item.label}</p>
    {/snippet}
  </Carousel>
</div>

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
