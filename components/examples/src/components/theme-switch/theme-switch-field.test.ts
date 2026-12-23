/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render, screen } = await import('@testing-library/svelte');
const { default: SettingRowThemeSwitchFixture } =
  await import('@lostgradient/cinder/test/fixtures/setting-row-theme-switch-fixture.svelte');

afterEach(() => cleanup());

/** The text of each element the switch names as a description. */
function descriptions(): (string | undefined)[] {
  const ids = screen.getByRole('radiogroup').getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent?.trim());
}

describe('ThemeSwitch in a SettingRow', () => {
  test('a row without an error describes the switch and leaves it valid', () => {
    render(SettingRowThemeSwitchFixture);
    expect(screen.getByRole('radiogroup').hasAttribute('aria-invalid')).toBe(false);
    expect(descriptions()).toEqual(['How the app looks.']);
  });

  test("the row's error marks the switch and is announced with it", () => {
    render(SettingRowThemeSwitchFixture, { props: { error: 'Your theme wasn’t saved.' } });
    expect(screen.getByRole('radiogroup').getAttribute('aria-invalid')).toBe('true');
    expect(descriptions()).toContain('Your theme wasn’t saved.');
  });

  test("the switch's own description joins the row's", () => {
    render(SettingRowThemeSwitchFixture, { props: { describedBy: 'elsewhere' } });
    const describedBy = screen.getByRole('radiogroup').getAttribute('aria-describedby');
    expect(describedBy?.split(' ')).toContain('elsewhere');
    expect(descriptions()).toContain('How the app looks.');
  });
});
