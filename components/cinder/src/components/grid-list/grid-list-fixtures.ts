/**
 * Browser fixtures for GridList.
 *
 * The default `assertion` fixture is the application's own. `media-bleed` draws a card whose
 * thumbnail runs to the card's edges beside one that keeps it inset, so the layout tests can
 * measure the image against the card's edges and the title's inset, which happy-dom cannot.
 * `selectable` draws the selection checkbox on a title-only card (with a subtitle, to show it
 * shares the title's edge), an inset-image and a bleed-image card, one preset selected so every
 * box shows. `highlighted` sets a highlighted, a selected, a
 * highlighted and selected, and a plain card side by side. `subtitle-lines` sets a subtitle
 * clamped to one line, to two, and unclamped in one row.
 */
export default [
  {
    name: 'media-bleed',
    host: './grid-list.fixture.svelte',
  },
  {
    name: 'selectable',
    host: './grid-list.fixture.svelte',
    props: {
      variant: 'selectable',
    },
  },
  {
    name: 'selection-reveal',
    host: './grid-list.fixture.svelte',
    props: {
      variant: 'selection-reveal',
    },
  },
  {
    name: 'highlighted',
    host: './grid-list.fixture.svelte',
    props: {
      variant: 'highlighted',
    },
  },
  {
    name: 'subtitle-lines',
    host: './grid-list.fixture.svelte',
    props: {
      variant: 'subtitle-lines',
    },
  },
];
