/**
 * Visual-regression fixtures for the chart annotations and `scrub` mode. `annotations` shows
 * reference lines, markers, end labels, an axis range and line styles; `scrub` shows the slider
 * over three series, one with a gap, and a selected x.
 */
export default [
  { name: 'annotations', host: './line-chart-annotations.fixture.svelte' },
  { name: 'scrub', host: './line-chart-scrub.fixture.svelte' },
];
