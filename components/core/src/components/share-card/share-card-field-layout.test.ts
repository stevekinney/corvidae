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
  test('the actions never ride inside the value field, so the value keeps the whole row', () => {
    // An action inside the field's trailing addon took room the value needs, and the link ended
    // in an ellipsis that hid its distinguishing tail. The actions sit in a row of their own.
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
      const row = container.querySelector('.cinder-share-card__actions');
      expect(row).not.toBeNull();
      expect(row?.parentElement).toBe(container.querySelector('.cinder-share-card'));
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

  test('the value field is a read-only, named, titled input', () => {
    const value = 'https://example.com/a/b/c';
    const { container } = render(ShareCard, { value });
    const field = container.querySelector<HTMLInputElement>('.cinder-share-card__value')!;
    expect(field.tagName).toBe('INPUT');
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

  test('an icon-only action names itself as a tooltip and a labelled one does not repeat itself', () => {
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
    expect(getByRole('button', { name: 'Copy link' }).getAttribute('title')).toBe('Copy link');
    expect(getByRole('button', { name: 'Copy title' }).hasAttribute('title')).toBe(false);
  });

  test('two icon-only actions that share the default icon warn, and a distinct icon silences it', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    render(ShareCard, { value, actions: twoActions });
    await Promise.resolve();
    expect(warn.mock.calls.some((call) => String(call[0]).includes('identical'))).toBe(true);
    warn.mockClear();
    cleanup();
    const icon = createRawSnippet(() => ({ render: () => '<span data-distinct></span>' }));
    const { container } = render(ShareCard, {
      value,
      actions: [
        { ...twoActions[0]!, icon },
        { ...twoActions[1]!, icon },
      ],
    });
    await Promise.resolve();
    expect(warn.mock.calls.some((call) => String(call[0]).includes('identical'))).toBe(false);
    expect(container.querySelectorAll('[data-distinct]').length).toBe(2);
    warn.mockRestore();
  });
});
