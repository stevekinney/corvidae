/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import type { EditorView } from '@milkdown/prose/view';
import { afterEach, describe, expect, test } from 'bun:test';

setupHappyDom();

const [{ default: MarkdownEditor }, { cleanup, render, waitFor }] = await Promise.all([
  import('./markdown-editor.svelte'),
  import('@testing-library/svelte'),
]);

const { Selection } = await import('@milkdown/prose/state');

afterEach(() => {
  cleanup();
});

function readView(component: { getView(): EditorView | null }): EditorView {
  const view = component.getView();
  if (!view) throw new Error('The editor has not mounted.');
  return view;
}

/**
 * The component's side of the caret surface: props reach the editor, and the exported methods
 * reach it back. The editor's own behavior is covered in `reference-chips.test.ts`.
 */
describe('MarkdownEditor caret completion surface', () => {
  async function mount(props: Record<string, unknown> = {}) {
    const result = render(MarkdownEditor, {
      props: {
        id: 'caret-surface-editor',
        label: 'Caret surface editor',
        toolbarEnabled: false,
        value: 'Ask [Planner](agent:42) ',
        referenceSchemes: { agent: { kind: 'Agent' } },
        ...props,
      },
    });
    await waitFor(() => {
      // The editing surface is both in the document and attached to the component's handle.
      expect(result.component.getEditableElement()).not.toBeNull();
      expect(result.component.getView()).not.toBeNull();
    });
    return result;
  }

  test('referenceSchemes loads a chip with the kind-and-label name', async () => {
    const result = await mount();

    await waitFor(() => {
      expect(result.getByRole('img', { name: 'Agent Planner' })).toBeTruthy();
    });
  });

  test('getEditableElement is the editing surface', async () => {
    const result = await mount();

    expect(result.component.getEditableElement()).toBe(
      result.container.querySelector('.ProseMirror'),
    );
  });

  test('getCaretContext and replaceBeforeCaret reach the editor', async () => {
    const result = await mount({ value: 'Ask @pl' });
    await waitFor(() => {
      expect(result.component.getCaretContext()).not.toBeNull();
    });
    // Put the caret at the end of the text, the way a user's last keystroke leaves it.
    const view = readView(result.component);
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));

    expect(result.component.getCaretContext()).toEqual({
      textBeforeCaret: 'Ask @pl',
      inCode: false,
      collapsed: true,
    });
    expect(
      result.component.replaceBeforeCaret(3, { label: 'Planner', scheme: 'agent', id: '42' }),
    ).toBe(true);
    expect(result.component.getMarkdown().trimEnd()).toBe('Ask [Planner](agent:42)');
  });

  test('onCaretContextChange and onBeforeKeyDown are called, and the host can take a key', async () => {
    const contexts: unknown[] = [];
    const keys: string[] = [];
    const result = await mount({
      value: 'Hello',
      onCaretContextChange: (context: unknown) => contexts.push(context),
      onBeforeKeyDown: (event: KeyboardEvent) => {
        keys.push(event.key);
        return event.key === 'Escape';
      },
    });
    const view = readView(result.component);
    view.dispatch(view.state.tr.insertText('!', 1));

    expect(contexts.length).toBeGreaterThan(0);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    });
    view.dom.dispatchEvent(escape);
    view.dom.dispatchEvent(arrow);

    expect(keys).toEqual(['Escape', 'ArrowDown']);
    expect(escape.defaultPrevented).toBe(true);
    expect(arrow.defaultPrevented).toBe(false);
  });

  test('without schemes the methods are safe to call and a chip is never made', async () => {
    const result = await mount({ referenceSchemes: undefined, value: 'Ask @pl' });

    expect(
      result.component.replaceBeforeCaret(3, { label: 'Planner', scheme: 'agent', id: '42' }),
    ).toBe(false);
  });
});
