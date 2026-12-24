import { describe, expect, test } from 'bun:test';

import { landingLooks } from './landing-looks.ts';

describe('landingLooks', () => {
  // Cinder computes these from the accent once, at the page's root. A look that set only the accent
  // turned Cinder's blue under the pointer.
  test('each look sets the hover, pressed and focus colors that follow its accent', async () => {
    const [, ...looks] = await landingLooks();
    expect(looks.length).toBeGreaterThan(0);
    for (const { name, style } of looks) {
      const set = new Set([...style.matchAll(/(--[\w-]+):/g)].map((match) => match[1]));
      for (const property of [
        '--cinder-accent-solid-hover',
        '--cinder-accent-solid-active-on-fill',
        '--cinder-ring-color',
      ]) {
        expect({ name, property, set: set.has(property) }).toEqual({ name, property, set: true });
      }
    }
  });
});
