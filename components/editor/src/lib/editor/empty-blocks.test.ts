/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { Selection } from 'prosemirror-state';
import { drainMount, installFakeClock } from '../test/fake-clock.js';
import { createEditor } from './editor.js';
import type { EmptyBlocksOption } from './empty-blocks.ts';
import type { EditorConfig, EditorState } from './types.js';

setupHappyDom();

let editorState: EditorState | undefined;

afterEach(async () => {
  if (!editorState) return;
  editorState.markDestroyed();
  await editorState.editor.destroy();
  editorState = undefined;
});

/** What the serializer writes for `initialContent`, with empty blocks left out or not. */
async function written(initialContent: string, omitEmptyBlocks = true): Promise<string> {
  const container = document.createElement('div');
  document.body.append(container);
  const clock = installFakeClock();
  const config: EditorConfig & EmptyBlocksOption = { initialContent, omitEmptyBlocks };
  try {
    editorState = await drainMount(createEditor(container, config), clock);
    return editorState.getMarkdown();
  } finally {
    clock.restore();
  }
}

const CASES: readonly (readonly [name: string, source: string, expected: string])[] = [
  ['an empty paragraph between two', 'one\n\n<br />\n\ntwo', 'one\n\ntwo'],
  ['empty paragraphs at both ends', '<br />\n\none\n\n<br />\n\n<br />\n', 'one'],
  ['an empty list item', '* a\n* <br />\n* b', '* a\n* b'],
  ['a list of nothing', 'a\n\n* <br />\n\nb', 'a\n\nb'],
  ['a quote with nothing in it', 'a\n\n> <br />\n\nb', 'a\n\nb'],
  ['a list in a quote with nothing in it', '> * <br />', ''],
  // The bare marker, with the nested list still under it.
  ['an item with only a list under it', '* <br />\n\n  * nested', '* * nested'],
  ['that item again as written', '* * nested', '* * nested'],
  ['an empty ordered item', '1. a\n2. <br />\n3. b', '1. a\n2. b'],
  ['an empty paragraph inside a quote', '> one\n>\n> <br />\n>\n> two', '> one\n>\n> two'],
  ['nothing at all', '<br />\n', ''],
  ['a break typed as characters', 'a \\<br /> b', 'a \\<br /> b'],
  ['a break in a block of code', '```\n<br />\n```', '```\n<br />\n```'],
  ['a break inside a line', 'a<br />b', 'a<br />b'],
  // Written with `***` the third list took its neighbor's marker, and the two became one.
  [
    'neighboring lists where one begins with a rule',
    '- a\n\n* b\n\n- ___\n\n  d',
    '* a\n\n- b\n\n* ___\n\n  d',
  ],
  ['an empty table cell', '| a | b |\n| - | - |\n|   | x |', '| a | b |\n| - | - |\n|   | x |'],
];

describe('omitEmptyBlocks', () => {
  for (const [name, source, expected] of CASES) {
    test(`writes ${name}`, async () => {
      expect(await written(source)).toBe(expected);
    });
  }

  // Milkdown before 7.22.2 dropped the break as it read the text, so any edit wrote `ab`.
  for (const omitEmptyBlocks of [true, false]) {
    test(`an edit elsewhere keeps a break inside a line, ${omitEmptyBlocks ? 'on' : 'off'}`, async () => {
      await written('a<br />b\n\nend', omitEmptyBlocks);
      const { view } = editorState!;
      view.dispatch(view.state.tr.insertText('z', Selection.atEnd(view.state.doc).head));
      expect(editorState!.getMarkdown().trim()).toBe('a<br />b\n\nendz');
    });
  }

  test('is off unless asked for', async () => {
    expect(await written('one\n\n<br />\n\ntwo', false)).toContain('<br />');
  });
});
