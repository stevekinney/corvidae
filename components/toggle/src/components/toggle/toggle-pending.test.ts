/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: Toggle } = await import('./toggle.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function switchOf(container: HTMLElement): HTMLInputElement {
  return requiredInstance(container.querySelector('input[role="switch"]'), HTMLInputElement);
}

describe('Toggle pending', () => {
  test('a pending switch is busy, inert and still focusable, and ignores a press', async () => {
    const onCheckedChange = mock();
    const { container } = render(Toggle, {
      props: { id: 'runs', label: 'Enabled', checked: true, pending: true, onCheckedChange },
    });
    const button = switchOf(container);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.closest('.cinder-toggle')!.hasAttribute('data-cinder-pending')).toBe(true);
    // Not natively disabled, so focus is not lost when the switch starts or stops waiting.
    expect(button.disabled).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    expect(button.checked).toBe(true);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test('a press on the label or the state words of a pending switch changes nothing either', async () => {
    const onCheckedChange = mock();
    const { container } = render(Toggle, {
      props: {
        id: 'runs-label',
        label: 'Enabled',
        checked: false,
        pending: true,
        stateText: { on: 'On', off: 'Off' },
        onCheckedChange,
      },
    });
    await fireEvent.click(
      requiredInstance(container.querySelector('.cinder-toggle-field__label'), HTMLElement),
    );
    await fireEvent.click(
      requiredInstance(container.querySelector('.cinder-toggle-field__state'), HTMLElement),
    );
    expect(switchOf(container).checked).toBe(false);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test('a switch that is not pending is not busy, and a press changes it', async () => {
    const onCheckedChange = mock();
    const { container } = render(Toggle, {
      props: { id: 'plain', label: 'Enabled', checked: false, onCheckedChange },
    });
    const button = switchOf(container);
    expect(button.hasAttribute('aria-busy')).toBe(false);
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(button.closest('.cinder-toggle')!.hasAttribute('data-cinder-pending')).toBe(false);
    await fireEvent.click(button);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  test('a switch takes a press again once it stops waiting', async () => {
    const onCheckedChange = mock();
    const { container, rerender } = render(Toggle, {
      props: { id: 'again', label: 'Enabled', checked: false, pending: true, onCheckedChange },
    });
    await fireEvent.click(switchOf(container));
    expect(onCheckedChange).not.toHaveBeenCalled();
    await rerender({ pending: false });
    expect(switchOf(container).hasAttribute('aria-busy')).toBe(false);
    await fireEvent.click(switchOf(container));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  test('draws a spinner in the thumb, takes the grey off, and holds it still under reduced motion', async () => {
    const css = await Bun.file(new URL('./toggle.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-toggle\[data-cinder-pending\] \.cinder-toggle__thumb::after\s*\{[^}]*animation: cinder-toggle-spin/,
    );
    expect(css).toMatch(/\.cinder-toggle\[data-cinder-pending\]\s*\{[^}]*filter: none/);
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\)[^{]*\{[^{}]*\.cinder-toggle\[data-cinder-pending\][^{}]*::after\s*\{\s*animation: none/,
    );
  });
});
