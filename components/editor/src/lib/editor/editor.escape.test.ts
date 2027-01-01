/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { $prose } from '@milkdown/kit/utils';
import { Plugin, TextSelection } from '@milkdown/prose/state';
import { afterEach, describe, expect, test } from 'bun:test';
import { drainMount, installFakeClock } from '../test/fake-clock.js';
import { createEditor } from './editor.js';
import type { EditorConfig, EditorState } from './types.js';

setupHappyDom();

let editorState: EditorState | undefined;

afterEach(async () => {
  if (!editorState) return;
  editorState.markDestroyed();
  await editorState.editor.destroy();
  editorState = undefined;
});

async function mount(config: EditorConfig): Promise<EditorState> {
  const container = document.createElement('div');
  document.body.append(container);
  const clock = installFakeClock();
  try {
    editorState = await drainMount(createEditor(container, config), clock);
    return editorState;
  } finally {
    clock.restore();
  }
}

function press(editor: EditorState, key: string, keyCode: number): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  return event;
}

/** A dialog closes on Escape only if nothing prevented the key's default action. */
describe('Escape in the editor', () => {
  for (const [name, initialContent, at] of [
    ['a paragraph', 'word', 1],
    ['a list item', '- word', 3],
    ['a block of code', '```\nword\n```', 1],
    ['a table cell', '| word |\n| --- |', 4],
  ] as const) {
    test(`is left to whatever holds the editor from ${name}`, async () => {
      const editor = await mount({ initialContent });
      const { view } = editor;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));

      expect(press(editor, 'Escape', 27).defaultPrevented).toBe(false);
    });
  }

  test('is taken when the host takes it', async () => {
    const editor = await mount({ initialContent: 'word', onbeforekeydown: () => true });

    expect(press(editor, 'Escape', 27).defaultPrevented).toBe(true);
  });

  test('is not offered to the plugins while an input method holds it', async () => {
    const offered: string[] = [];
    const editor = await mount({
      initialContent: 'word',
      plugins: [
        $prose(
          () =>
            new Plugin({
              props: { handleKeyDown: (_view, event) => (offered.push(event.key), false) },
            }),
        ),
      ],
    });

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    expect(editor.view.composing).toBe(true);
    // As a browser sends it: the view ends a composition at a key that is not part of one.
    const escape = { key: 'Escape', keyCode: 27, isComposing: true, bubbles: true };
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', escape));
    expect(editor.view.composing).toBe(true);
    expect(offered).toEqual([]);
  });

  test('leaves Enter as the editor takes it', async () => {
    const editor = await mount({ initialContent: 'word' });

    expect(press(editor, 'Enter', 13).defaultPrevented).toBe(true);
  });
});
