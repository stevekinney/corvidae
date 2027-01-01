/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { drainMount, installFakeClock } from '../test/fake-clock.js';
import { createEditor } from './editor.js';
import type { EditorState } from './types.js';

setupHappyDom();

/** The parts of ProseMirror's view the editor reads that its public type leaves out. */
const HIDDEN = new Set<PropertyKey>(['domObserver', 'input']);
const reflectGet = Reflect.get;
const read = spyOn(Reflect, 'get');
let editor: EditorState | undefined;

afterEach(async () => {
  read.mockRestore();
  editor?.markDestroyed();
  await editor?.editor.destroy();
});

/** A prosemirror-view release once dropped such a part, and the editor threw as it was made. */
test('works with a view that has none of the hidden parts', async () => {
  const missing = new Set<PropertyKey>();
  read.mockImplementation((target: object, key: PropertyKey, ...receiver: unknown[]) => {
    if (HIDDEN.has(key) && 'someProp' in target) {
      missing.add(key);
      return undefined;
    }
    return reflectGet(target, key, ...receiver);
  });
  const container = document.createElement('div');
  document.body.append(container);
  const clock = installFakeClock();
  try {
    editor = await drainMount(createEditor(container, { initialContent: 'word' }), clock);
  } finally {
    clock.restore();
  }

  editor.focus('end');
  const enter = new KeyboardEvent('keydown', {
    key: 'Enter',
    keyCode: 13,
    bubbles: true,
    cancelable: true,
  });
  editor.view.dom.dispatchEvent(enter);

  expect(missing).toEqual(HIDDEN);
  expect(enter.defaultPrevented).toBe(true);
  expect(editor.view.state.doc.childCount).toBe(2);
});
