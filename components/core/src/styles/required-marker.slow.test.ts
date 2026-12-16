/**
 * Every label that marks a field required renders the shared `RequiredMarker` component
 * (`_internal/required-marker.svelte`), never its own copy of the markup, so the indicator cannot
 * drift between surfaces. This scans every Svelte source for the marker's class name: only the
 * component itself may spell it, and it must pair a hidden asterisk with the visually hidden word
 * "required".
 */

import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';

const source = new URL('../', import.meta.url).pathname;
const spellers: string[] = [];
for await (const path of new Glob('**/*.svelte').scan({ cwd: source, absolute: true })) {
  const text = await Bun.file(path).text();
  if (text.includes('cinder-_required-marker')) spellers.push(path.slice(source.length));
}

describe('required marker', () => {
  test('only the shared component spells the marker', () => {
    expect(spellers).toEqual(['_internal/required-marker.svelte']);
  });

  test('the shared component pairs a hidden asterisk with the visually hidden word', async () => {
    const markup = await Bun.file(`${source}_internal/required-marker.svelte`).text();
    expect(markup).toMatch(/aria-hidden="true">\*<\/span/);
    expect(markup).toMatch(/cinder-sr-only">required</);
  });
});
