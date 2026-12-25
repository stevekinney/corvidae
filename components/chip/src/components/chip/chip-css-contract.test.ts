/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Chip } = await import('./chip.svelte');

afterEach(() => cleanup());

const chipCss = await Bun.file(new URL('./chip.css', import.meta.url)).text();

function appendChipStyles() {
  const style = document.createElement('style');
  style.textContent = chipCss;
  document.head.append(style);
  return () => style.remove();
}

function rootSurface(chip: Element) {
  const style = getComputedStyle(chip);
  return {
    backgroundColor: style.backgroundColor,
    borderColor: style.borderColor,
    borderRadius: style.borderRadius,
  };
}

function cssRuleBody(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return chipCss.match(new RegExp(`${escapedSelector}\\s*\\{([\\s\\S]*?)\\}`))?.[1] ?? '';
}

describe('Chip surface and CSS contracts', () => {
  test('resting display and removable roots share a surface; a toggle shares its fill and radius', () => {
    const removeChipStyles = appendChipStyles();
    try {
      const display = render(Chip, { label: 'Display chip' });
      const toggle = render(Chip, { mode: 'toggle', label: 'Toggle chip', pressed: false });
      const removable = render(Chip, { mode: 'removable', label: 'Removable chip' });

      const chips = [display.container, toggle.container, removable.container].map((container) => {
        const chip = container.querySelector('.cinder-chip');
        expect(chip).not.toBeNull();
        return requiredInstance(chip, Element);
      });
      const surfaces = chips.map(rootSurface);

      // A toggle is a control: it keeps the label's fill and radius and adds the control edge.
      expect(surfaces[1]!.backgroundColor).toEqual(surfaces[0]!.backgroundColor);
      expect(surfaces[1]!.borderRadius).toEqual(surfaces[0]!.borderRadius);
      expect(surfaces[2]).toEqual(surfaces[0]);
    } finally {
      removeChipStyles();
    }
  });

  // Loupe audit round three: a resting toggle drawn exactly like the static chip beside it gave no
  // sign it could be pressed, so a toggle carries the control edge and a label does not.
  test('a resting toggle chip carries the control edge and a display chip does not', () => {
    expect(chipCss).toMatch(
      /button\.cinder-chip:not\(\[aria-pressed='true'\], :disabled\):not\(:focus-visible\) \{\s*border-color: var\(--cinder-border-control\);/,
    );
  });

  // The hover and press overlays are the chip's background image, which the shorthand clears.
  test('a resting toggle chip of any variant is unfilled and leaves the hover overlay alone', () => {
    const body = cssRuleBody(
      "button.cinder-chip[data-cinder-variant]:not([aria-pressed='true'], :disabled)",
    );
    expect(body).toContain('background-color: var(--cinder-surface-raised)');
    expect(body).not.toMatch(/background(-image)?:/);
  });

  test('a disabled toggle that is off keeps a dimmed outline and no fill', () => {
    const body = cssRuleBody("button.cinder-chip:disabled:not([aria-pressed='true'])");
    expect(body).toContain('background: transparent');
    expect(body).toContain('border-color: var(--cinder-border)');
  });

  test('an unselected display chip is filled with no edge (COR-2312)', () => {
    expect(cssRuleBody('.cinder-chip')).toContain(
      'border: var(--cinder-border-width) solid transparent',
    );
    expect(cssRuleBody('.cinder-chip')).toContain('background: var(--cinder-surface-inset)');
    const neutral = cssRuleBody(".cinder-chip[data-cinder-variant='neutral']");
    expect(neutral).toContain('background: var(--cinder-status-neutral-background)');
    expect(neutral).toContain('border-color: transparent');
    expect(chipCss).not.toContain('var(--cinder-border-strong);\n');
  });

  test.each(['neutral', 'accent'])(
    'a selected %s chip is the accent tint with an accent edge and no ring, never a solid accent fill',
    (variant) => {
      const body = cssRuleBody(
        `.cinder-chip[aria-pressed='true'][data-cinder-variant='${variant}']`,
      );
      expect(body).toContain('background: var(--cinder-accent-background)');
      expect(body).toContain('color: var(--cinder-accent-text)');
      expect(body).toContain('border-color: var(--cinder-accent-border)');
      expect(body).not.toContain('box-shadow');
      expect(body).not.toContain('background: var(--cinder-accent-solid)');
      expect(body).not.toContain('var(--cinder-surface-pressed)');
    },
  );

  test('a selected toggle chip shows a hidden check glyph and keeps its name', () => {
    const pressed = render(Chip, { mode: 'toggle', label: 'Open', pressed: true });
    const chip = requiredInstance(pressed.container.querySelector('button.cinder-chip'), Element);
    const check = chip.querySelector('.cinder-chip__check');
    expect(check).not.toBeNull();
    expect(check?.getAttribute('aria-hidden')).toBe('true');
    expect(check?.querySelector('svg')).not.toBeNull();
    expect(chip.textContent?.trim()).toBe('Open');

    const unpressed = render(Chip, { mode: 'toggle', label: 'Closed', pressed: false });
    expect(unpressed.container.querySelector('.cinder-chip__check')).toBeNull();
  });

  test('a toggle chip is a control and takes a control-height step', () => {
    const body = cssRuleBody('button.cinder-chip');
    expect(body).toContain('min-block-size: var(--cinder-control-height-xs)');
    expect(body).toContain('box-sizing: border-box');
  });

  test('every chip mode is painted the same minimum height, so a mixed row shares one line', () => {
    const body = cssRuleBody('.cinder-chip');
    expect(body).toContain('min-block-size: var(--_cinder-compact-control-height)');
    expect(body).toContain('box-sizing: border-box');
  });

  test('the remove button is a 24px target that takes its extra size back out of the chip', () => {
    const body = chipCss.match(/\n {2}\.cinder-chip__remove \{([^}]*)\}/)?.[1] ?? '';
    expect(body).toContain('inline-size: 1.5rem');
    expect(body).toContain('block-size: 1.5rem');
    expect(body).toContain('margin-block: calc(-1 * var(--cinder-space-1))');
  });

  test('the remove cross paints about 9px: an 18px icon box, half of which is the cross', () => {
    const body = cssRuleBody('.cinder-chip__remove-icon');
    expect(body).toContain('inline-size: 1.125rem');
    expect(body).toContain('block-size: 1.125rem');
  });

  test('a toggle keeps the chip weight and answers a press', () => {
    expect(cssRuleBody('button.cinder-chip')).toContain('font-weight: var(--cinder-font-medium)');
    expect(chipCss).toMatch(
      /button\.cinder-chip:active:not\(:disabled\) \{[^}]*background-image:/s,
    );
  });

  test('a coarse pointer keeps the painted toggle compact and expands only its hit area', () => {
    expect(chipCss).toMatch(
      /@media \(any-pointer: coarse\) \{\s*button\.cinder-chip \{[^}]*min-block-size: var\(--_cinder-compact-control-height\)/s,
    );
    expect(chipCss).toMatch(
      /button\.cinder-chip::before \{[^}]*position: absolute;[^}]*--cinder-touch-target-min/s,
    );
  });

  test('remove button hover uses a circular hover surface without overriding variant color', () => {
    const body = cssRuleBody('.cinder-chip__remove:hover:not(:disabled)');
    expect(body).toContain('background-color: var(--cinder-surface-hover)');
    expect(body).not.toContain('color: var(--cinder-text-default)');
    expect(chipCss).toContain('border-radius: var(--cinder-radius-full)');
  });

  // Native attribute passthrough regression tests.
  // These guard that the HTMLAttributes union extension works end-to-end:
  // arbitrary native attrs reach the DOM, but component-controlled attrs cannot be clobbered.
});

describe('Chip disabled-label contrast guard', () => {
  const css = readFileSync(new URL('./chip.css', import.meta.url), 'utf8');

  test('disabled chip label uses the --cinder-text-disabled token (both paths)', () => {
    const block = css.match(
      /\.cinder-chip\[data-cinder-disabled\]\s*\.cinder-chip__label,\s*button\.cinder-chip:disabled\s*\.cinder-chip__label[\s\S]*?\{[^}]*\}/,
    )?.[0];
    expect(block).toBeDefined();
    expect(block).toContain('color: var(--cinder-text-disabled)');
  });

  test('the disabled chip root does NOT use opacity (would trap the label below AA)', () => {
    // Mute is expressed via color tokens, never a root opacity that composites
    // the label down. The two disabled-root selectors share one combined rule
    // (`button.cinder-chip:disabled, .cinder-chip[data-cinder-disabled] { … }`).
    // Match either selector order — grouped-selector order is cosmetic and a
    // formatter could swap it without changing behavior. Assert no `opacity:`
    // declaration appears in that rule body; the label and icon rules below it
    // set their own colors and are matched separately.
    const buttonFirst =
      /button\.cinder-chip:disabled,\s*\.cinder-chip\[data-cinder-disabled\]\s*\{[^}]*\}/;
    const attrFirst =
      /\.cinder-chip\[data-cinder-disabled\],\s*button\.cinder-chip:disabled\s*\{[^}]*\}/;
    const disabledRoot = (css.match(buttonFirst) ?? css.match(attrFirst))?.[0];
    expect(disabledRoot).toBeDefined();
    expect(disabledRoot).not.toContain('opacity');
  });
});

// A pressed status chip was a solid fill: a pressed Failed filter read as a delete button and
// outweighed the page's primary action (owner, 2026-12-25). It wears its status's tint instead.
describe('Chip pressed-state foreground tokens', () => {
  test.each(['success', 'warning', 'danger', 'info'])(
    'a pressed %s chip is its status tint, never a solid fill',
    (variant) => {
      const body = cssRuleBody(`.cinder-chip[data-cinder-variant='${variant}']`);
      expect(body).toContain(`background: var(--cinder-status-${variant}-background)`);
      expect(body).toContain(`color: var(--cinder-status-${variant}-text)`);
      expect(body).toContain(`border-color: var(--cinder-status-${variant}-border)`);
      expect(chipCss).not.toContain(`--cinder-status-${variant}-solid`);
    },
  );
});

describe('Chip label height follows the text', () => {
  // Loupe audit round two, 2026-12-16: the small chip fixed its line height at 1rem, so the label
  // was cut when the text was enlarged. The line height is unitless.
  test('the small chip sets a unitless line height', () => {
    const body = cssRuleBody(".cinder-chip[data-cinder-size='sm']");
    expect(body).toMatch(/line-height:\s*\d+(\.\d+)?;/);
    expect(body).not.toMatch(/line-height:\s*[\d.]+r?em/);
  });
});
