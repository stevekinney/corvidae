/** Every row label, bar, axis label and legend entry is in the server HTML. */
import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const { prepareSvelteServerSources, renderSvelteOnServer } = await import('@lostgradient/testing');

const path = fileURLToPath(new URL('./gantt-chart.svelte', import.meta.url));
await prepareSvelteServerSources([path]);

const html = await renderSvelteOnServer(path, {
  label: 'Pipeline',
  scale: 'elapsed',
  xAxis: { label: 'Since the push' },
  rows: [
    {
      id: 'checks',
      label: 'Static checks',
      bars: [
        { id: 'lint', label: 'Lint', start: 0, end: 40_000, status: 'succeeded' },
        { id: 'types', label: 'Types', start: 10_000, end: 120_000, status: 'failed' },
      ],
    },
    {
      id: 'deploy',
      label: 'Production deploy',
      bars: [{ id: 'ship', label: 'Ship', start: 90_000, end: 90_000, status: 'skipped' }],
    },
  ],
});

test('the server HTML holds the rows, bars, axis and legend', () => {
  expect(html.match(/class="cinder-gantt-chart__bar[ "]/g)).toHaveLength(3);
  for (const text of ['Static checks', 'Production deploy', 'Since the push', '1 min', '2 min']) {
    expect(html).toContain(text);
  }
  for (const status of ['Succeeded', 'Failed', 'Skipped']) {
    expect(html).toContain(`</span>${status}`);
  }
  expect(html).toContain('aria-label="Lint, Static checks, 0 to 40 s, Succeeded"');
});
