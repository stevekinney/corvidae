import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';
setupHappyDom();
const { render, fireEvent } = await import('@testing-library/svelte');
const { default: Form } = await import('./form.svelte');

const content = createRawSnippet<[{ submitting: boolean }]>(() => ({
  render: () => '<button type="submit">Save</button>',
}));

describe('Form', () => {
  test('prevents duplicate submissions while async submit is pending', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const { container } = render(Form, {
      props: {
        onSubmit: async () => {
          calls += 1;
          await pending;
        },
        children: content,
      },
    });
    const form = container.querySelector('form')!;
    await fireEvent.submit(form);
    await fireEvent.submit(form);
    expect(calls).toBe(1);
    expect(form.hasAttribute('data-cinder-submitting')).toBe(true);
    release();
    await pending;
    // load-proof: Svelte effects, event handlers and promise continuations settle in the microtask queue, so this turn only drains them and awaits no timer or IO
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(form.hasAttribute('data-cinder-submitting')).toBe(false);
  });

  test('prevents the native second submit event while pending', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const { container } = render(Form, {
      props: { onSubmit: () => pending, children: content },
    });
    const form = container.querySelector('form')!;
    const event = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    const duplicate = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(duplicate);
    expect(duplicate.defaultPrevented).toBe(true);
    release();
    await pending;
  });

  test('is a single reading column by default, and fills its container when asked', () => {
    const column = render(Form, { props: { children: content } });
    expect(column.container.querySelector('form')!.hasAttribute('data-cinder-reading-column')).toBe(
      true,
    );
    column.unmount();
    const wide = render(Form, { props: { readingColumn: false, children: content } });
    expect(wide.container.querySelector('form')!.hasAttribute('data-cinder-reading-column')).toBe(
      false,
    );
  });

  test('spaces its children as a column, so stacked fields never touch', async () => {
    const css = await Bun.file(new URL('./form.css', import.meta.url)).text();
    const rule = /\.cinder-form\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('display: grid');
    expect(rule).toContain('gap: var(--cinder-space-4)');
  });

  test('preserves native submission when no handler is provided', () => {
    const { container } = render(Form, { props: { children: content } });
    const event = new Event('submit', { bubbles: true, cancelable: true });
    container.querySelector('form')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
