/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { yieldEventLoopTurn } from '@lostgradient/testing/wait-until';
import { afterEach, expect, test } from 'bun:test';

setupHappyDom();

const { cleanup, render, waitFor } = await import('@testing-library/svelte');
const { default: ReferenceCompletionExample } =
  await import('./reference-completion.example.svelte');

afterEach(cleanup);

const menu = () => document.body.querySelector('.cinder-command-menu');

function press(editable: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  editable.dispatchEvent(event);
  return event;
}

/** Mounts the example and finds the editor the way a person does: by its editable element. */
async function mountExample() {
  render(ReferenceCompletionExample, { mountIdPrefix: 'reference-completion' });
  await waitFor(() => expect(document.querySelector('.ProseMirror')).not.toBeNull());
  const editable = document.querySelector<HTMLElement>('.ProseMirror');
  if (!editable) throw new Error('The editor has not mounted.');
  editable.focus();
  // happy-dom has no layout, and the menu only opens against a caret rectangle.
  Range.prototype.getBoundingClientRect = () => new DOMRect(40, 60, 2, 18);
  Range.prototype.getClientRects = () => [new DOMRect(40, 60, 2, 18)] as unknown as DOMRectList;
  return editable;
}

/** Lets the editor read the DOM change or the selection change it was just handed. */
async function settle() {
  // load-proof: the editor shows nothing when it has read a selection or a DOM change; every caller
  // goes on to wait on the state it expects, so an overrun here fails there, never passes.
  for (let turn = 0; turn < 8; turn += 1) await yieldEventLoopTurn();
}

/** Puts the caret in a text node, the way a click does, and lets the editor see it. */
async function placeCaret(text: Node, offset: number) {
  document.getSelection()?.collapse(text, offset);
  document.dispatchEvent(new Event('selectionchange'));
  await settle();
}

/** Types into a text node at the caret: edit the node, move the caret after the text. */
async function typeInto(text: Text, offset: number, typed: string) {
  await placeCaret(text, offset);
  const value = text.data;
  text.data = value.slice(0, offset) + typed + value.slice(offset);
  document.getSelection()?.collapse(text, offset + typed.length);
  await settle();
}

/** Turns the paragraph into a two-item bullet list by typing "- " and pressing Enter mid-line. */
async function makeTwoItemList(editable: HTMLElement) {
  const paragraphText = editable.querySelector('p')?.firstChild as Text;
  await typeInto(paragraphText, 0, '-');
  await typeInto(paragraphText, 1, ' ');
  await waitFor(() => expect(editable.querySelector('ul > li')).not.toBeNull());
  await placeCaret(editable.querySelector('li p')?.firstChild as Text, 9);
  press(editable, 'Enter');
  await waitFor(() => expect(editable.querySelectorAll('ul > li')).toHaveLength(2));
  return editable.querySelectorAll('li p')[1]?.lastChild as Text;
}

/** Types " @gr" at the end of `text`, which opens the menu with Grace Hopper first. */
async function openMenuAfter(text: Text, trigger = ' @gr') {
  await typeInto(text, text.data.length, trigger);
  await waitFor(() => expect(menu()).not.toBeNull());
}

test('Tab selects the active option and does not indent the list item', async () => {
  const editable = await mountExample();
  await openMenuAfter(await makeTwoItemList(editable));

  expect(press(editable, 'ArrowDown').defaultPrevented).toBe(true);
  expect(press(editable, 'Tab').defaultPrevented).toBe(true);

  // The chip replaced the typed query, and the second item is still a sibling of the first: the
  // editor's own Tab binding did not also run.
  await waitFor(() => expect(editable.textContent).toContain('Grace Hopper'));
  expect(editable.textContent).not.toContain('@gr');
  expect(editable.querySelectorAll('ul > li')).toHaveLength(2);
  expect(editable.querySelector('li li')).toBeNull();
});

test("a modified Tab is not the menu's, so it stays with the editor and with focus traversal", async () => {
  const editable = await mountExample();
  await openMenuAfter(editable.querySelector('p')?.lastChild as Text);

  for (const modifier of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const) {
    expect(press(editable, 'Tab', { [modifier]: true }).defaultPrevented).toBe(false);
  }
  // Still open, and nothing was inserted.
  expect(menu()).not.toBeNull();
  expect(editable.textContent).not.toContain('Grace Hopper');
});

test('Tab is left to the editor when no person matches the query', async () => {
  const editable = await mountExample();
  await openMenuAfter(editable.querySelector('p')?.lastChild as Text, ' @zzz');

  // Nothing to select, so the menu would do nothing with Tab: the editor must not lose it.
  expect(press(editable, 'Tab').defaultPrevented).toBe(false);
});
