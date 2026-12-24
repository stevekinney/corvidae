/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { markupSnippet } from './share-card-test-support.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: ShareCard } = await import('./share-card.svelte');
afterEach(() => {
  cleanup();
  if (jest.isFakeTimers()) jest.useRealTimers();
});

describe('ShareCard value field and actions', () => {
  test('the actions sit beside the value they act on, never inside its field', () => {
    // An action inside the field's trailing addon took room the value needs, and the link ended
    // in an ellipsis that hid its distinguishing tail. The value wraps, so it shares its line.
    for (const actions of [
      undefined,
      [{ key: 'copy', label: 'Copy', copyValue: 'https://example.com/a' }],
      [
        {
          key: 'copy',
          label: 'Copy',
          labelSnippet: markupSnippet('<strong>Copy it</strong>'),
          copyValue: 'https://example.com/a',
        },
      ],
    ]) {
      const { container, unmount } = render(ShareCard, {
        value: 'https://example.com/a',
        ...(actions ? { actions } : {}),
      });
      expect(container.querySelectorAll('.cinder-share-card__value')).toHaveLength(1);
      expect(container.querySelector('.cinder-input-group')).toBeNull();
      const row = container.querySelector<HTMLElement>('.cinder-share-card__row');
      expect(row?.querySelector('.cinder-share-card__value')).not.toBeNull();
      expect(container.querySelector('.cinder-share-card__actions')?.parentElement).toBe(row);
      unmount();
    }
  });

  test('the value field keeps its native element and selection when the actions change', async () => {
    const richLabel = createRawSnippet(() => ({ render: () => '<span>Copy it</span>' }));
    const value = 'https://example.com/a/b/c';
    const plainActions = [{ key: 'copy', label: 'Copy', copyValue: value }];
    const richActions = [{ key: 'copy', label: 'Copy', labelSnippet: richLabel, copyValue: value }];

    const { container, rerender } = render(ShareCard, { value, actions: plainActions });
    const field = () => container.querySelectorAll<HTMLInputElement>('.cinder-share-card__value');
    expect(field()).toHaveLength(1);
    const before = field()[0]!;
    before.focus();
    before.setSelectionRange(8, 19);

    await rerender({ actions: richActions });
    expect(field()).toHaveLength(1);
    expect(field()[0]).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(before.selectionStart).toBe(8);
    expect(before.selectionEnd).toBe(19);
  });

  test('the value field is a read-only, named, titled textarea so a long link wraps', () => {
    const value = 'https://example.com/a/b/c';
    const { container } = render(ShareCard, { value });
    const field = container.querySelector<HTMLTextAreaElement>('.cinder-share-card__value')!;
    expect(field.tagName).toBe('TEXTAREA');
    expect(field.value).toBe(value);
    expect(field.readOnly).toBe(true);
    expect(field.getAttribute('title')).toBe(value);
    expect(field.getAttribute('aria-label')).toBe('Link to share');
  });
});

describe('ShareCard with more than one action', () => {
  const value = 'https://reports.example.com/r/q4-revenue-2024';
  const twoActions = [
    { key: 'copy-link', label: 'Copy link', copyValue: value },
    { key: 'copy-text', label: 'Copy title', copyValue: 'Q4 Revenue Report' },
  ];

  test('an action shows its label as text, and a labelSnippet replaces that text', () => {
    const { getByRole } = render(ShareCard, {
      value,
      actions: [
        { key: 'a', label: 'Copy link', copyValue: value },
        {
          key: 'b',
          label: 'Copy title',
          labelSnippet: markupSnippet('<strong>Copy title</strong>'),
          copyValue: 'x',
        },
      ],
    });
    expect(getByRole('button', { name: 'Copy link' }).textContent?.trim()).toBe('Copy link');
    expect(getByRole('button', { name: 'Copy title' }).querySelector('strong')?.textContent).toBe(
      'Copy title',
    );
  });

  test('two actions that share the default icon stay distinguishable by their visible labels', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { getByRole } = render(ShareCard, { value, actions: twoActions });
    expect(getByRole('button', { name: 'Copy link' }).textContent?.trim()).toBe('Copy link');
    expect(getByRole('button', { name: 'Copy title' }).textContent?.trim()).toBe('Copy title');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('ShareCard value field cascade', () => {
  test('the value field out-ranks the Textarea sheet, so it sizes to one line and shows no resize grip', async () => {
    // The Textarea sheet (6rem minimum height, vertical resize) lives in the same layer and may
    // load after this one, so a lone class tied with it and lost: a one-line URL sat in a
    // four-line box. The doubled class has to win in any import order.
    const css = await Bun.file(new URL('./share-card.css', import.meta.url)).text();
    const rule = css.match(/\.cinder-textarea\.cinder-share-card__value \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('min-block-size: var(--cinder-control-height-md)');
    expect(rule).toContain('resize: none');
    expect(css).not.toMatch(/^\s*\.cinder-share-card__value \{/m);
  });

  test('the read-only value drops the dashed grey that read as a disabled field', async () => {
    const css = await Bun.file(new URL('./share-card.css', import.meta.url)).text();
    const rule =
      css.match(
        /\.cinder-textarea\.cinder-share-card__value\[readonly\]:not\(:disabled\) \{([^}]*)\}/,
      )?.[1] ?? '';
    expect(rule).toContain('border-style: solid');
    expect(rule).toContain('background: transparent');
  });
});
