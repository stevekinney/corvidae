/// <reference lib="dom" />
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: ColorSwatchPicker } = await import('./color-swatch-picker.svelte');
const { default: BoundValue } = await import('./bound-value.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Two themes that share a light color, and a plain swatch with that color too. */
const themes = [
  { color: '#ffffff', secondaryColor: '#000000', value: 'mono', name: 'Mono' },
  { color: '#ffffff', secondaryColor: '#1d4ed8', value: 'ocean', name: 'Ocean' },
  { color: '#ffffff', name: 'Paper' },
];

const options = (container: Element) => [
  ...container.querySelectorAll<HTMLElement>('[role="option"]'),
];
const selection = (container: Element) =>
  options(container).map((option) => option.getAttribute('aria-selected'));

describe('a swatch identified by value', () => {
  test('keeps swatches that share a color, and selects each on its own', async () => {
    const onValueChange = mock();
    const { container } = render(ColorSwatchPicker, {
      colors: themes,
      label: 'Theme',
      onValueChange,
    });
    expect(options(container)).toHaveLength(3);
    for (const [index, value] of ['mono', 'ocean', '#ffffff'].entries()) {
      await fireEvent.click(options(container)[index]!);
      expect(onValueChange).toHaveBeenLastCalledWith(value);
      expect(selection(container)).toEqual([0, 1, 2].map((other) => String(other === index)));
    }
  });

  test('passes value to the bound value', async () => {
    const { container, getByTestId } = render(BoundValue, { colors: themes });
    await fireEvent.click(options(container)[1]!);
    expect(getByTestId('bound').textContent).toBe('ocean');
  });

  test('is what duplicates are removed by', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(ColorSwatchPicker, {
        colors: [...themes, { color: '#ff0000', value: 'mono' }],
        label: 'Theme',
      });
      expect(options(container)).toHaveLength(3);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Duplicate color values'));
    } finally {
      warn.mockRestore();
    }
  });

  test('carries keyboard focus across a reordered palette', async () => {
    const onValueChange = mock();
    const { container, rerender } = render(ColorSwatchPicker, {
      colors: themes,
      label: 'Theme',
      value: 'mono',
      onValueChange,
    });
    const listbox = container.querySelector('[role="listbox"]')!;
    await fireEvent.keyDown(listbox, { key: 'ArrowRight' });
    await rerender({ colors: [themes[2]!, themes[0]!, themes[1]!] });
    expect(options(container).map((option) => option.getAttribute('tabindex'))).toEqual([
      '-1',
      '-1',
      '0',
    ]);
    await fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onValueChange).toHaveBeenLastCalledWith('ocean');
  });
});

describe('a two-tone swatch', () => {
  test('takes both colors, and a single-color swatch takes none of the new ones', () => {
    const { container } = render(ColorSwatchPicker, { colors: themes, label: 'Theme' });
    const [mono, , paper] = options(container);
    expect(mono!.getAttribute('style')).toContain('--swatch-secondary-color: #000000');
    expect(mono!.hasAttribute('data-cinder-two-tone')).toBe(true);
    expect(paper!.getAttribute('style')).toBe('--swatch-color: #ffffff;');
    expect(paper!.hasAttribute('data-cinder-two-tone')).toBe(false);
  });

  test('is named by its name, and by both colors without one', () => {
    const { container } = render(ColorSwatchPicker, {
      colors: [themes[0]!, { color: '#000000', secondaryColor: '#ffffff' }, themes[2]!],
      label: 'Theme',
    });
    expect(options(container).map((option) => option.getAttribute('aria-label'))).toEqual([
      'Mono',
      '#000000, #ffffff',
      'Paper, #ffffff',
    ]);
  });

  test('shows the checkerboard when either color is translucent', () => {
    const { container } = render(ColorSwatchPicker, {
      colors: [
        { color: '#000000', secondaryColor: '#ffffff80', value: 'second translucent' },
        { color: '#00000080', secondaryColor: '#ffffff', value: 'first translucent' },
        { color: '#000000', secondaryColor: '#ffffff', value: 'opaque' },
      ],
      label: 'Theme',
    });
    expect(options(container).map((option) => option.hasAttribute('data-cinder-alpha'))).toEqual([
      true,
      true,
      false,
    ]);
  });
});
