/** Every dot, joining line, estimate and category label is in the server HTML. */
import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const { prepareSvelteServerSources, renderSvelteOnServer } = await import('@lostgradient/testing');

const path = fileURLToPath(new URL('./dot-plot.svelte', import.meta.url));
await prepareSvelteServerSources([path]);

const categories = ['Before the change', 'After the change'];
const html = await renderSvelteOnServer(path, {
  label: 'Latency',
  categories,
  series: [
    {
      id: 'a',
      label: 'Observed',
      observations: [
        { category: categories[0], value: 10, pairId: 'p' },
        { category: categories[1], value: 6, pairId: 'p' },
        { category: categories[1], value: 6 },
      ],
      estimates: [{ category: categories[0], value: 9, low: 7, high: 12 }],
    },
  ],
});

const count = (pattern: RegExp) => html.match(pattern)?.length ?? 0;

test('the server HTML holds every mark and label', () => {
  expect(count(/class="cinder-dot-plot__dot[ "]/g)).toBe(3);
  expect(count(/class="cinder-dot-plot__link[ "]/g)).toBe(1);
  expect(count(/class="cinder-dot-plot__interval[ "]/g)).toBe(1);
  expect(count(/class="cinder-dot-plot__point[ "]/g)).toBe(1);
  for (const category of categories) expect(html).toContain(`>${category}</span>`);
  // Positions are percentages, so nothing is scaled with the page.
  expect(html).not.toContain('viewBox="0 0 640');
});
