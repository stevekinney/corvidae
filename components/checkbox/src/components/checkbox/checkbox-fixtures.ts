/**
 * Browser fixtures for Checkbox.
 *
 * The default `assertion` fixture is the application's own. `alignment` lays out single-line and
 * three-line labels beside the box, the task variant, a described field and a bare box, so the
 * layout tests can measure the hit area and the first-line alignment that happy-dom cannot.
 * `label-hidden` is a box whose label is hidden visually and kept as its accessible name.
 */
export default [
  {
    name: 'alignment',
    host: './checkbox.fixture.svelte',
  },
  {
    name: 'label-hidden',
    props: {
      id: 'checkbox-label-hidden',
      label: 'Select Sunrise',
      labelVisible: false,
    },
  },
];
