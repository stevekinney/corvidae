/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, jest, spyOn, test } from 'bun:test';
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');

const { default: ShareCard } = await import('./share-card.svelte');
afterEach(() => {
  cleanup();
  if (jest.isFakeTimers()) jest.useRealTimers();
});

describe('ShareCard value field', () => {
  test('a multiline value shows its line breaks and logs no warning', () => {
    // The value field is a textarea, so a multi-line value is displayed as written and copied
    // natively; there is nothing to warn about.
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(ShareCard, { value: 'Line one\nLine two' });
      const valueField = container.querySelector<HTMLTextAreaElement>('.cinder-share-card__value')!;
      expect(valueField.value).toBe('Line one\nLine two');
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("the value field survives an ambient form's native reset", async () => {
    // Mount DIRECTLY inside a real `<form>`: the attachment reads `element.form` at mount time,
    // so the field must already be inside its final form ancestor to reproduce the real case (a
    // "Reset filters" button elsewhere on the page).
    const form = document.createElement('form');
    document.body.appendChild(form);
    const { rerender } = render(ShareCard, {
      target: form,
      props: { value: 'https://example.com/first' },
    });

    // Change the prop AFTER mount, mirroring a reuse of the same ShareCard instance for a
    // different link: the mount-time `defaultValue` a native reset reverts to now differs from the
    // current, true `value`.
    await rerender({ value: 'https://example.com/second' });
    const valueField = form.querySelector<HTMLTextAreaElement>('.cinder-share-card__value')!;
    expect(valueField.value).toBe('https://example.com/second');

    form.reset();

    // Restoration is deferred by one microtask: the `reset` event fires BEFORE the controls are
    // cleared, so a synchronous re-assert inside the listener would be overwritten.
    await Promise.resolve();

    expect(valueField.value).toBe('https://example.com/second');

    form.remove();
  });
});
