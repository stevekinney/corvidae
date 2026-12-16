/**
 * A Button label that is cut with an ellipsis carries its full words as a `title`; one that fits
 * carries none. happy-dom has no layout engine, so the measured widths are set by hand.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

setupHappyDom();
const { cleanup, render } = await import('@testing-library/svelte');
const { default: Button } = await import('./button.svelte');
const { exposeTruncatedLabel } = await import('./button-label-title.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function labelBox(words: string, scrollWidth: number, clientWidth: number): HTMLSpanElement {
  const label = document.createElement('span');
  label.textContent = words;
  Object.defineProperty(label, 'scrollWidth', { value: scrollWidth, configurable: true });
  Object.defineProperty(label, 'clientWidth', { value: clientWidth, configurable: true });
  return label;
}

describe('a truncated Button label exposes its full words', () => {
  test('a label wider than its box gets the words as a title', () => {
    const label = labelBox('Move the weekly review to Friday afternoon at four', 400, 160);
    const cleanupAttachment = exposeTruncatedLabel(label);
    expect(label.title).toBe('Move the weekly review to Friday afternoon at four');
    if (typeof cleanupAttachment === 'function') cleanupAttachment();
  });

  test('a label that fits gets no title', () => {
    const label = labelBox('Save', 40, 40);
    label.title = 'stale';
    const cleanupAttachment = exposeTruncatedLabel(label);
    expect(label.hasAttribute('title')).toBe(false);
    if (typeof cleanupAttachment === 'function') cleanupAttachment();
  });

  test('a rendered Button label is wired to the attachment and starts without a title', () => {
    const { container } = render(Button, { label: 'Save' });
    const label = container.querySelector('.cinder-button__label');
    expect(label?.textContent).toBe('Save');
    expect(label?.hasAttribute('title')).toBe(false);
  });
});
