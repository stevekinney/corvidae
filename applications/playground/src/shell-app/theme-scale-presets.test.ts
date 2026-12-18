import { describe, expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import { editableState, type ThemeEnvelope } from './theme-draft-types.ts';

import { createEnvelope } from './theme-envelope.ts';
import { buttonsFollowCorners, withButtonCorners } from './theme-scale-presets.ts';
import { overrideValue } from './theme-token-edit.ts';

/** A theme whose medium button corner was set by hand to 6px and then protected. */
function protectedCorner(): ThemeEnvelope {
  const envelope = createEnvelope('corners', 'Corners', cinderThemeBase());
  const state = editableState(envelope);
  const authored = {
    ...envelope,
    overrides: {
      ...state.overrides,
      shared: { button: { radius: { md: { $type: 'dimension', $value: '6px' } } } },
    },
    locked: ['button.radius.md'],
  } as ThemeEnvelope;
  return authored;
}

describe('buttons follow the corner scale', () => {
  // A protected token keeps its value through every scale and palette operation; the corner link
  // overwrote it with an alias, and turning the link off removed it.
  test('leaves a protected button corner as it was, both ways', () => {
    const envelope = protectedCorner();
    for (const follow of [true, false]) {
      const next = withButtonCorners(envelope, editableState(envelope), 'shared', follow);
      expect(overrideValue({ ...envelope, ...next }, 'shared', 'button.radius.md')).toBe('6px');
    }
  });

  test('links the unprotected corners, and reads as following once they are', () => {
    const envelope = protectedCorner();
    const next = withButtonCorners(envelope, editableState(envelope), 'shared', true);
    const linked = { ...envelope, ...next };
    expect(overrideValue(linked, 'shared', 'button.radius.lg')).toBe('{radius.large}');
    expect(buttonsFollowCorners(linked, 'shared')).toBe(true);
    expect(buttonsFollowCorners(envelope, 'shared')).toBe(false);
  });
});
