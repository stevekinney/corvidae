/**
 * COR-3461: the server HTML of DatePicker is what an unhydrated page submits, and a picker without
 * `name` or `required` carries neither. Rendered with the real Svelte server runtime.
 */
import { describe, expect, test } from 'bun:test';

import { prepareSvelteServerSource, renderSvelteOnServer } from '@lostgradient/testing';

const source = new URL('./date-picker.svelte', import.meta.url).pathname;
const props = { id: 'due', label: 'Due', value: '2026-06-29' };

// Server rendering spawns Bun processes, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(source);
const [plain, named] = await Promise.all([
  renderSvelteOnServer(source, props),
  renderSvelteOnServer(source, { ...props, name: 'due' }),
]);

describe('DatePicker server HTML', () => {
  test('differs with name only by that attribute, and has none without it', () => {
    expect(plain).not.toContain(' name=');
    expect(plain).not.toContain(' required');
    expect(named.split(' name="due"')).toHaveLength(2);
    expect(named.replace(' name="due"', '')).toBe(plain);
  });
});
