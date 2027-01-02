/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
// ChoiceGridItem requires the ChoiceGrid context, so it is exercised through a
// fixture that wraps it in a real ChoiceGrid parent.
const { default: Wrapper } = await import('../../test/fixtures/choice-grid-fixture.svelte');

afterEach(() => {
  cleanup();
});

const items = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B', disabled: true },
  { value: 'c', label: 'C', state: 'correct' as const },
];

describe('ChoiceGridItem', () => {
  test('exposes only the shortcuts supplied by the caller on the answer buttons', () => {
    const { getByRole } = render(Wrapper, {
      onActivate: () => {},
      items: [
        { value: 'a', label: 'A', keyboardShortcut: '1' },
        { value: 'b', label: 'B' },
      ],
    });

    expect(getByRole('button', { name: 'A' }).getAttribute('aria-keyshortcuts')).toBe('1');
    expect(getByRole('button', { name: 'B' }).hasAttribute('aria-keyshortcuts')).toBe(false);
  });

  test('renders role="radio" with aria-checked in single-select mode', () => {
    const { container } = render(Wrapper, { value: 'a', ariaLabel: 'Pick one', items });
    const first = container.querySelectorAll('[role="radio"]')[0];
    expect(first?.getAttribute('aria-checked')).toBe('true');
  });

  test('renders role="checkbox" in multi-select mode', () => {
    const { container } = render(Wrapper, {
      multiple: true,
      values: ['a'],
      ariaLabel: 'Pick some',
      items,
    });
    expect(container.querySelectorAll('[role="checkbox"]').length).toBe(items.length);
  });

  test('a disabled item carries aria-disabled and is not focusable', () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    const disabled = container.querySelectorAll('[role="radio"]')[1];
    expect(disabled?.getAttribute('aria-disabled')).toBe('true');
    expect(disabled?.getAttribute('tabindex')).toBe('-1');
  });

  test('a feedback state is stamped as data-cinder-state', () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    const correct = container.querySelectorAll('[role="radio"]')[2];
    expect(correct?.getAttribute('data-cinder-state')).toBe('correct');
  });

  test('neutral items omit the data-cinder-state attribute', () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    const neutral = container.querySelectorAll('[role="radio"]')[0];
    expect(neutral?.hasAttribute('data-cinder-state')).toBe(false);
  });

  test('clicking an item selects it', async () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    const second = requiredInstance(container.querySelectorAll('[role="radio"]')[0], HTMLElement);
    await fireEvent.click(second);
    expect(second.getAttribute('aria-checked')).toBe('true');
  });

  test('clicking a disabled item does not select it', async () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    const disabled = requiredInstance(container.querySelectorAll('[role="radio"]')[1], HTMLElement);
    await fireEvent.click(disabled);
    expect(disabled.getAttribute('aria-checked')).toBe('false');
  });

  test('renders its label content', () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items });
    expect(container.querySelector('.cinder-choice-grid-item__content')?.textContent).toContain(
      'A',
    );
  });

  test('size="sm" is stamped as data-cinder-size, and states keep the same attribute', () => {
    const { container } = render(Wrapper, { ariaLabel: 'Pick one', items, size: 'sm' });
    const correct = container.querySelectorAll('[role="radio"]')[2];
    expect(correct?.getAttribute('data-cinder-size')).toBe('sm');
    expect(correct?.getAttribute('data-cinder-state')).toBe('correct');
  });
});

// ---------------------------------------------------------------------------
// Compact size CSS contract (COR-330)
//
// happy-dom performs no real layout, so the sizing contract itself — fine
// vs. coarse pointer block-size, and that no state rule changes cell
// dimensions — is asserted against the authored CSS text, the same pattern
// slider.test.ts uses for its disabled-state contrast contract.
// ---------------------------------------------------------------------------

describe('ChoiceGridItem size CSS contract', () => {
  const styles = readFileSync(new URL('./choice-grid-item.css', import.meta.url), 'utf8');

  test('fine pointer: size="sm" matches the button sm block-size, padding, and font-size tokens', () => {
    expect(styles).toMatch(
      /\.cinder-choice-grid-item\[data-cinder-size='sm'\]\s*\{[^}]*block-size:\s*max\(var\(--cinder-button-height-sm\),\s*2\.25rem\);/,
    );
    expect(styles).toMatch(
      /\.cinder-choice-grid-item\[data-cinder-size='sm'\]\s*\{[^}]*padding:\s*var\(--cinder-button-padding-y-sm\)\s*var\(--cinder-button-padding-x-sm\);/,
    );
    expect(styles).toMatch(
      /\.cinder-choice-grid-item\[data-cinder-size='sm'\] \.cinder-choice-grid-item__content\s*\{[^}]*font-size:\s*max\(var\(--cinder-button-font-size-sm\),\s*var\(--cinder-text-sm\)\);/,
    );
  });

  test('forced colors: a selected tile thickens its edge, so the pick shows without colour', () => {
    const forced = styles.match(/@media \(forced-colors: active\)\s*\{([\s\S]*?)\n {2}\}/g) ?? [];
    const selected = forced.find((block) => block.includes('[data-cinder-selected]'));
    expect(selected, 'expected a forced-colors rule for the selected tile').toBeDefined();
    expect(selected).toMatch(/border-color:\s*Highlight;/);
    expect(selected).toMatch(/outline:\s*[\d.]+rem solid Highlight;/);
  });

  test('coarse pointer: size="sm" keeps its painted height and reaches 44px by a hit area', () => {
    const coarseBlock = styles.match(/@media \(any-pointer: coarse\)\s*\{([\s\S]*?)\n {2}\}/)?.[1];
    expect(coarseBlock, 'expected an @media (any-pointer: coarse) block').toBeDefined();
    expect(coarseBlock).toContain('(100% - 44px) / 2');
    expect(coarseBlock).not.toMatch(/min-block-size:\s*44px;/);
  });

  test('the row variant centres a one-line choice in a row held taller than its words (P3, COR-2728)', () => {
    const row = styles.match(
      /\.cinder-choice-grid-item\[data-cinder-variant='row'\]\s*\{([^}]*display: grid[^}]*)\}/,
    )?.[1];
    expect(row, 'expected the row variant rule').toBeDefined();
    expect(row).toMatch(/align-items:\s*start;/);
    expect(row).toMatch(/align-content:\s*center;/);
    expect(row).toMatch(/min-block-size:\s*var\(--_cinder-choice-card-min-block-size, 0\);/);
  });

  test('no selection/hover/focus/disabled/feedback rule sets block-size, padding, or font-size', () => {
    // Every state selector in this stylesheet: selected, disabled, and the
    // three feedback states. `size="sm"`'s own rules are excluded by name.
    const stateSelectors = [
      /\.cinder-choice-grid-item:focus-visible\s*\{[^}]*\}/,
      /\.cinder-choice-grid-item\[data-cinder-selected\]\s*\{[^}]*\}/,
      /\.cinder-choice-grid-item\[data-cinder-disabled\]\s*\{[^}]*\}/,
      /\.cinder-choice-grid-item\[data-cinder-state='correct'\]\s*\{[^}]*\}/,
      /\.cinder-choice-grid-item\[data-cinder-state='incorrect'\]\s*\{[^}]*\}/,
      /\.cinder-choice-grid-item\[data-cinder-state='pending'\]\s*\{[^}]*\}/,
    ];
    for (const selector of stateSelectors) {
      const rule = styles.match(selector)?.[0];
      expect(rule, `expected to find rule for ${selector}`).toBeDefined();
      expect(rule).not.toMatch(/block-size:|padding:|font-size:/);
    }
  });

  test('a graded tile renders its result as text, beside the glyph, so it never rests on hue', () => {
    const { container } = render(Wrapper, {
      ariaLabel: 'Pick one',
      items: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B', state: 'correct' as const },
        { value: 'c', label: 'C', state: 'incorrect' as const },
      ],
    });
    const tiles = container.querySelectorAll('[role="radio"]');
    expect(tiles[0]?.querySelector('.cinder-sr-only')).toBeNull();
    expect(tiles[1]?.querySelector('.cinder-sr-only')?.textContent).toBe('Correct');
    expect(tiles[2]?.querySelector('.cinder-sr-only')?.textContent).toBe('Incorrect');
    expect(
      [...tiles].map((tile) =>
        tile.querySelector('[data-cinder-mark]')?.getAttribute('data-cinder-mark'),
      ),
    ).toEqual([undefined, 'correct', 'incorrect']);
  });

  test('a disabled unselected tile takes the disabled fill, not only dimmer text', () => {
    expect(styles).toMatch(
      /\[data-cinder-disabled\]:not\(\[data-cinder-selected\]\):not\(\s*\[data-cinder-state\]\s*\)\s*\{[^}]*background:\s*var\(--cinder-fill-disabled\)/,
    );
  });

  test('a selected pill takes a tint and an inset ring, not only an accent hue', () => {
    expect(styles).toMatch(
      /\[data-cinder-selected\]:not\(\[data-cinder-state\]\):not\(\s*\[data-cinder-variant\]\s*\)\s*\{[^}]*background:[^}]*box-shadow:\s*inset/,
    );
  });
});

describe('ChoiceGridItem selection, focus and hover cues (layout cannot run here)', () => {
  async function css(): Promise<string> {
    return Bun.file(new URL('./choice-grid-item.css', import.meta.url)).text();
  }

  test('a focused tile keeps its own border, so focus never looks like a pick', async () => {
    const source = await css();
    const rule = /\.cinder-choice-grid-item:focus-visible \{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(rule).toContain('box-shadow');
    expect(rule).not.toContain('border-color');
  });

  test('hovering an unpicked tile changes its fill, not only its border', async () => {
    const source = await css();
    expect(source).toMatch(
      /border-color: var\(--cinder-border-control-hover\);\s*background: var\(--cinder-surface-hover\)/,
    );
  });
});
