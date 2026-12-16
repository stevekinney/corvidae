import { expect, test } from 'bun:test';

import { CONTRAST_PAIRINGS } from './pairings.ts';

// A pairing's description is what a theme author reads in a finding ("Accent text on canvas is
// too faint"). It names the colors in words; a token's name belongs in the id.
test('no pairing description spells out a token property', () => {
  const spelled = CONTRAST_PAIRINGS.flatMap((pairing) =>
    [pairing.foreground, pairing.background]
      .map((property) => property.replace(/^--cinder-/, ''))
      .filter((name) => name.includes('-') && pairing.description.includes(name))
      .map((name) => `${pairing.id}: "${pairing.description}" says ${name}`),
  );
  expect(spelled).toEqual([]);
});
