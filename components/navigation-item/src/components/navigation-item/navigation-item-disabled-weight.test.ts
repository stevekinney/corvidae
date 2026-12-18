import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./navigation-item.css', import.meta.url)).text();

describe('NavigationItem disabled state', () => {
  test('a disabled item drops to the regular weight, so colour is not the only cue', () => {
    expect(css).toMatch(
      /\.cinder-navigation-item\[aria-disabled='true'\]\s*\{[^}]*font-weight:\s*var\(--cinder-font-normal\);/,
    );
  });
});
