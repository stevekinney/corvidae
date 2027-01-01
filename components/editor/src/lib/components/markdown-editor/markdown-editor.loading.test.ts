/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

setupHappyDom();

const [{ default: MarkdownEditor }, { cleanup, render }] = await Promise.all([
  import('./markdown-editor.svelte'),
  import('@testing-library/svelte'),
]);

afterEach(() => cleanup());

/** Longer than Milkdown's listener debounce and the editor's own, together. */
const SETTLED_MILLISECONDS = 600;

describe('MarkdownEditor, loading a value', () => {
  // A list with room between its items is loaded tight and then set as it was given. Milkdown
  // 7.24.0 and newer does the same to any list that `*` or `+` starts.
  for (const stored of [
    '- one\n\n- two',
    '1. one\n\n2. two',
    '- one\n\n* two',
    '* one\n* two',
    '+ one\n  * two',
    '# Title\n\n* one',
  ]) {
    test(`${JSON.stringify(stored)} reports nothing and leaves nothing to undo`, async () => {
      const reported: string[] = [];
      const { container, component } = render(MarkdownEditor, {
        props: {
          id: 'loading',
          value: stored,
          onValueChange: (next: string) => void reported.push(next),
        },
      });
      await waitUntil(
        () =>
          container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') ===
          'true',
        { message: 'the editor is ready' },
      );
      // load-proof: nothing may ever be reported, and a longer wait only gives it more time to.
      await quietFor(SETTLED_MILLISECONDS);
      expect(reported).toEqual([]);
      const undo = container.querySelector('button[aria-label^="Undo"]');
      expect(undo?.hasAttribute('disabled')).toBe(true);
      expect(component.getMarkdown()).toContain('one');
    });
  }
});
