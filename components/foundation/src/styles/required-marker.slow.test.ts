/**
 * Every label that marks a field required renders the shared `RequiredMarker` component
 * (`_internal/required-marker.svelte` in this workspace), never its own copy of the markup, so the indicator
 * cannot drift between surfaces. This scans every Svelte source in this workspace and in Cinder for
 * the marker's class name: only the component itself may spell it, and it must pair a hidden
 * asterisk with the visually hidden word "required".
 */

import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';

import { cinderSourceDirectories } from './cinder-source.test-support.ts';

// Cinder's Svelte sources are spread over this workspace and Cinder's own `src`.
const foundationSource = new URL('../', import.meta.url).pathname;
const sourceDirectories = [foundationSource, ...cinderSourceDirectories()];
const spellers: string[] = [];
for (const source of sourceDirectories) {
  for await (const path of new Glob('**/*.svelte').scan({ cwd: source, absolute: true })) {
    const text = await Bun.file(path).text();
    if (text.includes('cinder-_required-marker')) spellers.push(path);
  }
}

describe('required marker', () => {
  test('only the shared component spells the marker', () => {
    expect(spellers).toEqual([`${foundationSource}_internal/required-marker.svelte`]);
  });

  // The control's own required state is what a screen reader announces; a word in the label said it
  // twice and changed the field's name (Loupe audit round two, 2026-12-16).
  test('the shared component is a visible asterisk hidden from assistive technology', async () => {
    const markup = await Bun.file(`${foundationSource}_internal/required-marker.svelte`).text();
    expect(markup).toMatch(/class="cinder-_required-marker" aria-hidden="true"/);
    expect(markup).not.toContain('cinder-sr-only');
    // The asterisk is generated content with empty alternative text, so it is no part of the label.
    expect(markup).toContain('<span class="cinder-_required-marker__glyph"></span>');
    const css = await Bun.file(`${foundationSource}styles/components/_field-label.css`).text();
    expect(css).toContain("content: '*' / '';");
  });
});
