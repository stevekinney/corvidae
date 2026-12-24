/**
 * COR-3461: the server HTML of DateRangeField is what an unhydrated page submits, and a field
 * without `name` or `required` carries neither. Rendered with the real Svelte server runtime.
 */
import { describe, expect, test } from 'bun:test';

import { prepareSvelteServerSource, renderSvelteOnServer } from '@lostgradient/testing';

const source = new URL('./date-range-field.svelte', import.meta.url).pathname;
const props = { id: 'stay', label: 'Stay', value: { start: '2026-06-10', end: '2026-06-12' } };

// Server rendering spawns Bun processes, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(source);
const [plain, named] = await Promise.all([
  renderSvelteOnServer(source, props),
  renderSvelteOnServer(source, { ...props, name: 'stay' }),
]);

describe('DateRangeField server HTML', () => {
  test('differs with name only by those attributes, and has none without it', () => {
    expect(plain).not.toContain(' name=');
    expect(plain).not.toContain(' required');
    const added = [' name="stay.start"', ' name="stay.end"'];
    for (const attribute of added) expect(named.split(attribute)).toHaveLength(2);
    expect(added.reduce((html, attribute) => html.replace(attribute, ''), named)).toBe(plain);
  });
});
