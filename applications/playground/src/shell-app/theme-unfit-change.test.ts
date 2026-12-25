import { describe, expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import type { ThemeEnvelope } from './theme-draft-types.ts';
import { createEnvelope } from './theme-envelope.ts';
import { describeUnfitChange } from './theme-unfit-change.ts';

const light = { colorMode: 'light', motion: 'default' } as const;
const dark = { colorMode: 'dark', motion: 'default' } as const;
const color = (components: [number, number, number]) => ({
  $type: 'color',
  $value: { colorSpace: 'oklch', components, alpha: 1 },
});

function themed(overrides: Partial<ThemeEnvelope['overrides']>): ThemeEnvelope {
  const envelope = createEnvelope('older', 'Older', cinderThemeBase());
  return { ...envelope, overrides: { ...envelope.overrides, ...overrides } };
}

describe('describing a change that keeps an older theme from updating', () => {
  test('a color has a swatch, and the value of the mode the preview shows', () => {
    const envelope = themed({
      light: { brand: { retired: color([0.6, 0.2, 30]) } },
      dark: { brand: { retired: color([0.4, 0.1, 90]) } },
    });
    const change = { path: 'brand.retired', reason: 'gone' } as const;
    const inLight = describeUnfitChange(envelope, change, light);
    expect(inLight).toMatchObject({ name: 'Brand retired', kind: 'color', reason: 'gone' });
    expect(inLight.value).toContain('0.6');
    expect(inLight.color).toContain('0.6');
    expect(describeUnfitChange(envelope, change, dark).value).toContain('0.4');
  });

  test('a change set in one mode is still described from the other', () => {
    const envelope = themed({ dark: { brand: { retired: color([0.4, 0.1, 90]) } } });
    const described = describeUnfitChange(
      envelope,
      { path: 'brand.retired', reason: 'gone' },
      light,
    );
    expect(described.value).toContain('0.4');
  });

  test('a length, a link to another token and a group’s own value each read as text', () => {
    const envelope = themed({
      shared: {
        radius: { retired: { $type: 'dimension', $value: { value: 3, unit: 'px' } } },
        space: { retired: { $type: 'dimension', $value: '{space.2}' } },
        accent: {
          solid: { $root: { $type: 'dimension', $value: { value: 5, unit: 'px' } } },
        },
      },
    });
    const say = (path: string) => describeUnfitChange(envelope, { path, reason: 'value' }, light);
    expect(say('radius.retired')).toMatchObject({ kind: 'radius', value: '3px' });
    expect(say('space.retired')).toMatchObject({ kind: 'other', value: 'same as space.2' });
    expect(say('accent.solid')).toMatchObject({ name: 'Accent solid', value: '5px' });
  });

  test('a value with too many parts to say is left out', () => {
    const envelope = themed({
      shared: { odd: { retired: { $type: 'other', $value: { one: 1, two: { three: 3 } } } } },
    });
    const described = describeUnfitChange(envelope, { path: 'odd.retired', reason: 'gone' }, light);
    expect(described).not.toHaveProperty('value');
  });
});
