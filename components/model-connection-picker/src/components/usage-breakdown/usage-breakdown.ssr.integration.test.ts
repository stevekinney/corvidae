import { renderSvelteOnServer } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

const component = new URL('./usage-breakdown.svelte', import.meta.url).pathname;
// The server's own zone is not UTC here, so only the component's choice can write UTC.
process.env['TZ'] = 'America/Denver';
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = await renderSvelteOnServer(component, {
  label: 'Usage',
  usage: {
    billing: 'plan',
    runtime: 'local',
    quotas: [{ label: 'Weekly', resetsAt: Date.UTC(2026, 0, 19, 9, 0) }],
  },
});
process.env['TZ'] = 'UTC';

// The server does not know the viewer's zone, and the first client render has to agree with it.
test('before the page is mounted, times are written in UTC', () => {
  expect(html).toMatch(/9:00.AM.UTC/);
});
