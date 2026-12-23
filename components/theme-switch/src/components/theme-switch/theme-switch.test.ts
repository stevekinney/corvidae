/// <reference lib="dom" />
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import, because testing-library
// reads `globalThis.document` at module-init.
setupHappyDom();

const { render, fireEvent, cleanup, screen } = await import('@testing-library/svelte');
const { default: ThemeSwitch } = await import('./theme-switch.svelte');

const themeSwitchCss = readFileSync(new URL('./theme-switch.css', import.meta.url), 'utf8');
const tokensBaseCss = readFileSync(
  new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')),
  'utf8',
);

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

type Position = 'light' | 'system' | 'dark';
const POSITIONS: readonly Position[] = ['light', 'system', 'dark'];
const NAMES: Record<Position, string> = { light: 'Light', system: 'System', dark: 'Dark' };

function radio(position: Position): HTMLButtonElement {
  return screen.getByRole('radio', { name: NAMES[position] });
}

function checked(): Position[] {
  return POSITIONS.filter((position) => radio(position).getAttribute('aria-checked') === 'true');
}

describe('ThemeSwitch — structure', () => {
  test('is a radiogroup named Theme with Light, System and Dark radios', () => {
    render(ThemeSwitch);
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(group.classList.contains('cinder-theme-switch')).toBe(true);
    expect(screen.getAllByRole('radio').map((button) => button.getAttribute('aria-label'))).toEqual(
      ['Light', 'System', 'Dark'],
    );
  });

  test('defaults to System and selects exactly one position', () => {
    render(ThemeSwitch);
    expect(checked()).toEqual(['system']);
  });

  test.each(POSITIONS)('value="%s" selects that position', (value) => {
    render(ThemeSwitch, { props: { value } });
    expect(checked()).toEqual([value]);
    expect(screen.getByRole('radiogroup').getAttribute('data-cinder-value')).toBe(value);
  });

  test('label names the radiogroup and id lands on it', () => {
    render(ThemeSwitch, { props: { label: 'Color theme', id: 'theme' } });
    const group = screen.getByRole('radiogroup', { name: 'Color theme' });
    expect(group.id).toBe('theme');
  });

  test('only the selected position is in the tab order (roving tabindex)', () => {
    render(ThemeSwitch, { props: { value: 'dark' } });
    expect(POSITIONS.map((position) => radio(position).getAttribute('tabindex'))).toEqual([
      '-1',
      '-1',
      '0',
    ]);
  });

  test('a value outside the three positions reads as System', () => {
    render(ThemeSwitch, { props: { value: 'auto' as never } });
    expect(checked()).toEqual(['system']);
  });

  test('icons are decorative', () => {
    const { container } = render(ThemeSwitch);
    const icons = container.querySelectorAll('.cinder-theme-switch__option svg');
    expect(icons.length).toBe(3);
    for (const icon of icons) expect(icon.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('ThemeSwitch — pointer selects each position and reports the value', () => {
  test.each(POSITIONS)('clicking %s selects it and reports it', async (position) => {
    const onValueChange = mock((_next: Position) => {});
    // Start on the opposite end, so every position is a real change.
    render(ThemeSwitch, {
      props: { value: position === 'light' ? 'dark' : 'light', onValueChange },
    });
    await fireEvent.click(radio(position));
    expect(checked()).toEqual([position]);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith(position);
  });

  test('clicking the selected position reports nothing', async () => {
    const onValueChange = mock((_next: Position) => {});
    render(ThemeSwitch, { props: { value: 'light', onValueChange } });
    await fireEvent.click(radio('light'));
    expect(onValueChange).not.toHaveBeenCalled();
    expect(checked()).toEqual(['light']);
  });
});

describe('ThemeSwitch — keyboard selects each position and reports the value', () => {
  async function press(key: string, from: Position, onValueChange = mock((_next: Position) => {})) {
    render(ThemeSwitch, { props: { value: from, onValueChange } });
    radio(from).focus();
    await fireEvent.keyDown(radio(from), { key });
    return onValueChange;
  }

  test.each([
    ['ArrowRight', 'light', 'system'],
    ['ArrowDown', 'light', 'system'],
    ['ArrowRight', 'system', 'dark'],
    ['ArrowLeft', 'dark', 'system'],
    ['ArrowUp', 'dark', 'system'],
    ['ArrowLeft', 'system', 'light'],
  ] as const)('%s from %s moves to %s', async (key, from, to) => {
    const onValueChange = await press(key, from);
    expect(checked()).toEqual([to]);
    expect(onValueChange).toHaveBeenCalledWith(to);
    expect(document.activeElement).toBe(radio(to));
  });

  test('arrows wrap from Dark to Light and from Light to Dark', async () => {
    const forward = await press('ArrowRight', 'dark');
    expect(forward).toHaveBeenCalledWith('light');
    expect(checked()).toEqual(['light']);
    cleanup();
    const backward = await press('ArrowLeft', 'light');
    expect(backward).toHaveBeenCalledWith('dark');
    expect(checked()).toEqual(['dark']);
  });

  test('Home selects Light and End selects Dark', async () => {
    const home = await press('Home', 'dark');
    expect(home).toHaveBeenCalledWith('light');
    cleanup();
    const end = await press('End', 'light');
    expect(end).toHaveBeenCalledWith('dark');
    expect(checked()).toEqual(['dark']);
    expect(document.activeElement).toBe(radio('dark'));
  });

  test('keys the group does not own are left alone', async () => {
    const onValueChange = await press('a', 'system');
    expect(onValueChange).not.toHaveBeenCalled();
    expect(checked()).toEqual(['system']);
  });

  test('positions are native buttons, so Space and Enter activate them as a click', async () => {
    const onValueChange = mock((_next: Position) => {});
    render(ThemeSwitch, { props: { value: 'light', onValueChange } });
    // A native <button> turns Space and Enter into a click, which the pointer tests cover; the
    // radio is a real button so no key handler of ours is needed.
    expect(radio('dark').tagName).toBe('BUTTON');
    expect(radio('dark').getAttribute('type')).toBe('button');
  });
});

describe('ThemeSwitch — disabled', () => {
  test('disables every position and ignores pointer and keys', async () => {
    const onValueChange = mock((_next: Position) => {});
    render(ThemeSwitch, { props: { value: 'light', disabled: true, onValueChange } });
    expect(screen.getByRole('radiogroup').getAttribute('aria-disabled')).toBe('true');
    for (const position of POSITIONS) expect(radio(position).disabled).toBe(true);
    await fireEvent.click(radio('dark'));
    await fireEvent.keyDown(radio('light'), { key: 'ArrowRight' });
    expect(onValueChange).not.toHaveBeenCalled();
    expect(checked()).toEqual(['light']);
  });
});

describe('ThemeSwitch — quiet sky and night track', () => {
  test('colors are oklch values or tokens, never hex or legacy color functions', () => {
    expect(themeSwitchCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(themeSwitchCss).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch)\(/);
  });

  function declaration(value: string, property: string): string | undefined {
    return new RegExp(
      `\\.cinder-theme-switch\\[data-cinder-value='${value}'\\]\\s*\\{[^}]*${property}:\\s*([^;]+);`,
    ).exec(themeSwitchCss)?.[1];
  }

  /**
   * The value the shared token stylesheet gives a token. The night swatches are the same in both
   * page themes, so a night token has one declaration and no theme block overrides it (COR-2394
   * moved the literals into the corpus without changing a color). The sky track, edge and thumb
   * carry a toned dark arm (Loupe audit round three, 2026-12-16), and the night edge a lighter one
   * that shows on a dark page (COR-3453), so each also has one declaration in the dark theme block
   * and one in the light block, after the `:root` recipe this returns.
   */
  function tokenValue(token: string): string | undefined {
    const declarations = [
      ...tokensBaseCss.matchAll(new RegExp(`^\\s*${token}:\\s*([^;]+);`, 'gm')),
    ];
    const toned = /^--cinder-theme-switch-(sky-(track|border|thumb)|night-border)$/.test(token);
    expect(declarations).toHaveLength(toned ? 3 : 1);
    return declarations[0]?.[1];
  }

  /** A position's declaration, resolved through the token it reads. */
  function painted(value: string, property: string): string | undefined {
    const reference = /^var\((--cinder-[a-z-]+)\)$/.exec(declaration(value, property) ?? '');
    expect(reference).not.toBeNull();
    return tokenValue(reference?.[1] ?? '');
  }

  test('the swatches are tokens, never literal colors (COR-2394)', () => {
    expect(themeSwitchCss).not.toMatch(/\boklch\(|\blight-dark\(/);
  });

  test('each position paints the agreed track and border: pale sky, neutral, deep night', () => {
    const track = '--_cinder-theme-switch-track';
    const border = '--_cinder-theme-switch-track-border';
    // The sky swatches carry a toned dark arm so a Light selection does not glare on a dark page
    // (Loupe audit round three, 2026-12-16); the night track stays fixed. The edges are measured
    // at 3:1 in `browser/tests/theme-switch-contrast.playwright.ts`.
    expect(painted('light', track)).toBe('light-dark(oklch(93% 0.04 235), oklch(70% 0.09 235))');
    expect(painted('light', border)).toBe('light-dark(oklch(62% 0.1 235), oklch(60% 0.1 235))');
    expect(painted('dark', track)).toBe('oklch(25% 0.05 265)');
    expect(painted('dark', border)).toBe('light-dark(oklch(38% 0.05 265), oklch(58% 0.05 265))');
    expect(declaration('system', track)).toBeUndefined();
    expect(themeSwitchCss).toContain('--_cinder-theme-switch-track: var(--cinder-surface-inset);');
    expect(themeSwitchCss).toContain(
      'border: 1px solid var(--_cinder-theme-switch-track-border, var(--cinder-border-contrast));',
    );
  });

  test('the raised thumb is white behind Light and a lifted night blue behind Dark', () => {
    expect(painted('light', '--_cinder-theme-switch-thumb')).toBe(
      'light-dark(oklch(100% 0 255), oklch(92% 0.01 245))',
    );
    expect(painted('light', '--_cinder-theme-switch-icon')).toBe('oklch(32% 0.014 245)');
    expect(painted('light', '--_cinder-theme-switch-icon-hover')).toBe('oklch(20% 0.018 245)');
    expect(painted('light', '--_cinder-theme-switch-icon-selected')).toBe('oklch(20% 0.018 245)');
    expect(painted('dark', '--_cinder-theme-switch-thumb')).toBe('oklch(42% 0.06 265)');
    expect(painted('dark', '--_cinder-theme-switch-icon-selected')).toBe('oklch(97% 0.01 265)');
    expect(painted('dark', '--_cinder-theme-switch-icon-hover')).toBe('oklch(97% 0.01 265)');
    expect(painted('dark', '--_cinder-theme-switch-icon')).toBe('oklch(80% 0.03 265)');
    // Every selected thumb carries an edge in its own icon colour, so Light and Dark are outlined
    // like System.
    expect(themeSwitchCss).toMatch(
      /color-mix\(\s*in oklch,\s*var\(--_cinder-theme-switch-icon-selected\),\s*transparent var\(--_cinder-theme-switch-thumb-edge-fade\)\s*\)/,
    );
    expect(tokenValue('--cinder-theme-switch-thumb-shadow-color')).toBe('oklch(0% 0 0 / 0.25)');
  });

  test('the System thumb is white in light and lifts to the track fill in dark', () => {
    expect(themeSwitchCss).toContain(
      '--_cinder-theme-switch-thumb: var(--cinder-theme-switch-system-thumb);',
    );
    const arms = [
      ...tokensBaseCss.matchAll(/^\s*--cinder-theme-switch-system-thumb:\s*([^;]+);/gm),
    ].map((match) => match[1]);
    // The `:root` default arm, then the dark and light theme blocks.
    expect(arms.join('\n')).toContain('var(--cinder-fill-track)');
    expect(arms.join('\n')).toContain('var(--cinder-surface-raised)');
  });

  test('the chosen System thumb draws a contrast ring so it reads against the track in dark', () => {
    expect(themeSwitchCss).toMatch(
      /\.cinder-theme-switch\[data-cinder-value='system'\] \.cinder-theme-switch__thumb \{[^}]*inset 0 0 0 var\(--cinder-border-width\) var\(--cinder-border-contrast\)/,
    );
  });

  test('each position is 34px by 26px with a 15px icon, in a 32px track', () => {
    expect(themeSwitchCss).toContain('--_cinder-theme-switch-segment-inline: 2.125rem;');
    expect(themeSwitchCss).toContain('--_cinder-theme-switch-segment-block: 1.625rem;');
    expect(themeSwitchCss).toMatch(/\.cinder-theme-switch__icon\s*\{[^}]*inline-size: 0\.9375rem/);
  });

  test('coarse pointers have separate touch columns and an independently painted track', () => {
    const coarse =
      themeSwitchCss.match(/@media \(any-pointer: coarse\)\s*\{([\s\S]*?)\n  \}/)?.[1] ?? '';
    expect(coarse).toContain('.cinder-theme-switch__option::before');
    expect(coarse).toContain('grid-auto-columns: var(--_cinder-theme-switch-hit-inline);');
    expect(coarse).toContain('.cinder-theme-switch::before');
    expect(coarse).toContain(
      'inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));',
    );
    expect(coarse).toContain('inset-inline: 0;');
    expect(coarse).not.toContain('--_cinder-theme-switch-segment-inline:');
    expect(coarse).not.toContain('--_cinder-theme-switch-segment-block:');
  });

  test('the thumb slides by a logical offset and honours reduced motion and forced colors', () => {
    expect(themeSwitchCss).toContain('margin-inline: calc(');
    expect(themeSwitchCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(themeSwitchCss).toContain('@media (forced-colors: active)');
  });
});

describe('ThemeSwitch element references', () => {
  test('binds its option buttons through reactive state, so Svelte raises no non-reactive binding warning', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(ThemeSwitch, { props: { value: 'system', onValueChange: () => {} } });
      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(
        messages.filter((message) => message.includes('binding_property_non_reactive')),
      ).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test('hovering an unselected segment washes its background as well as darkening the icon', () => {
    expect(themeSwitchCss).toMatch(
      /\.cinder-theme-switch__option\[aria-checked='false'\]:hover:not\(:disabled\) \{\s*color: var\(--_cinder-theme-switch-icon-hover\);\s*\/\*[^]*?\*\/\s*background-color: color-mix\(in oklch, currentColor, transparent 80%\);/,
    );
  });
});

describe('ThemeSwitch invalid', () => {
  test('an unmarked switch is neither invalid nor described', () => {
    render(ThemeSwitch);
    const group = screen.getByRole('radiogroup');
    expect(group.hasAttribute('aria-invalid')).toBe(false);
    expect(group.hasAttribute('aria-describedby')).toBe(false);
  });

  test.each([true, 'true'] as const)('aria-invalid %p marks the radiogroup', (invalid) => {
    render(ThemeSwitch, {
      props: { 'aria-invalid': invalid, 'aria-describedby': 'theme-error' },
    });
    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(group.getAttribute('aria-describedby')).toBe('theme-error');
  });

  test('aria-invalid false leaves the radiogroup unmarked', () => {
    render(ThemeSwitch, { props: { 'aria-invalid': false } });
    expect(screen.getByRole('radiogroup').hasAttribute('aria-invalid')).toBe(false);
  });
});

describe('ThemeSwitch disabled repaint', () => {
  // The grey filter alone left a disabled Light or Dark in its full sky or night tint, the same as a
  // live one (UI-040). A disabled switch takes the disabled tokens whatever its value.
  test('a disabled switch is repainted with the disabled tokens, not the sky or night tint', () => {
    const rule = /\.cinder-theme-switch\[data-cinder-disabled\]\s*\{([^}]*)\}/.exec(
      themeSwitchCss,
    )?.[1];
    expect(rule).toContain(
      '--_cinder-theme-switch-track: var(--cinder-control-background-disabled);',
    );
    expect(rule).toContain('--_cinder-theme-switch-thumb: var(--cinder-surface-raised);');
    expect(rule).toContain('--_cinder-theme-switch-icon: var(--cinder-text-disabled);');
  });

  // The locked thumb matched the grey track; a raised fill and a ring keep the chosen position readable.
  test('the locked thumb keeps a ring so it reads against the track', () => {
    const rule =
      /\.cinder-theme-switch\[data-cinder-disabled\] \.cinder-theme-switch__thumb\s*\{([^}]*)\}/.exec(
        themeSwitchCss,
      )?.[1];
    expect(rule).toContain('var(--cinder-border-contrast)');
  });
});
