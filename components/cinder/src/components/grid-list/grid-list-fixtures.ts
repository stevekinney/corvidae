/**
 * Browser fixtures for GridList.
 *
 * The default `assertion` fixture is the application's own. `media-bleed` draws a card whose
 * thumbnail runs to the card's edges beside one that keeps it inset, so the layout tests can
 * measure the image against the card's edges and the title's inset, which happy-dom cannot.
 */
export default [
  {
    name: 'media-bleed',
    host: './grid-list.fixture.svelte',
  },
];
