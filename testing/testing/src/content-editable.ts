/**
 * Driving a rich text editor (a `contenteditable` element, such as ProseMirror's) in a happy-dom
 * test through DOM events and DOM changes only, the way a browser delivers a keyboard and a
 * clipboard to it: a key is a keydown the page can take, and a character the page lets through
 * lands in the element's DOM at the caret, which the editor reads back as typing, so its input
 * rules see it.
 */

/** Modifier keys held with a key. */
export type KeyModifiers = Pick<KeyboardEventInit, 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>;

function keyboard(type: string, init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
}

/**
 * Let the editor read a change of its DOM and the page react to what it did. A DOM change reaches
 * the editor's `MutationObserver` on a microtask queued when the change was made, and what the
 * editor then does schedules the component's effects on further microtasks, so one microtask queued
 * after the change resumes behind both. No timer is involved, so a test with faked timers can type.
 */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await Promise.resolve();
}

/** The platform's command modifier, as an editor's keymaps read `Mod`. */
export function commandModifier(): Pick<KeyboardEventInit, 'metaKey' | 'ctrlKey'> {
  return /Mac|iP(?:hone|[oa]d)/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
}

/** Press a key in `editor`: a keydown, which the page or the editor's keymaps take. */
export async function pressKey(
  editor: HTMLElement,
  key: string,
  modifiers: KeyModifiers = {},
): Promise<KeyboardEvent> {
  const down = keyboard('keydown', { key, ...modifiers });
  editor.dispatchEvent(down);
  await settle();
  return down;
}

/**
 * Put `character` into `editor`'s DOM at the DOM caret, as a browser does for a key the page lets
 * through. With no caret in the editor, it goes at the end of its last text block.
 */
function insertAtDomCaret(editor: HTMLElement, character: string): void {
  const selection = editor.ownerDocument.getSelection();
  let node = selection?.focusNode ?? null;
  let offset = selection?.focusOffset ?? 0;
  if (node === null || !editor.contains(node)) {
    const blocks = editor.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, pre, code');
    node = blocks.item(blocks.length - 1) ?? editor;
    offset = node.childNodes.length;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    (node as Text).insertData(offset, character);
    selection?.collapse(node, offset + character.length);
    return;
  }
  const textNode = editor.ownerDocument.createTextNode(character);
  node.insertBefore(textNode, node.childNodes.item(offset));
  selection?.collapse(textNode, character.length);
}

/**
 * Type `text` into `editor` at its caret, one character at a time, the way a keyboard does. A line
 * break is Shift and Enter.
 */
export async function typeInto(editor: HTMLElement, text: string): Promise<void> {
  if (editor.ownerDocument.activeElement !== editor) editor.focus();
  for (const character of text) {
    if (character === '\n') {
      await pressKey(editor, 'Enter', { shiftKey: true });
      continue;
    }
    const down = keyboard('keydown', { key: character });
    editor.dispatchEvent(down);
    if (!down.defaultPrevented) insertAtDomCaret(editor, character);
    await settle();
  }
}

/**
 * Put `text` into `editor` at its caret in one piece, as an input method's commit, dictation or a
 * browser test's fill delivers it: one change of the DOM, with no key for each character.
 */
export async function commitText(editor: HTMLElement, text: string): Promise<void> {
  if (editor.ownerDocument.activeElement !== editor) editor.focus();
  insertAtDomCaret(editor, text);
  await settle();
}

/**
 * Select the first `text` in `editor`, or put the caret at its `start` or `end`, as a touch does:
 * the editor sees the touch, the DOM selection moves, and the document reports a `selectionchange`.
 * The touch tells an editor the selection was placed on purpose (ProseMirror otherwise takes a
 * caret at the start of the document just after focus for the browser's own reset, and undoes it).
 */
export async function selectText(
  editor: HTMLElement,
  text: string,
  place: 'all' | 'start' | 'end' = 'all',
): Promise<void> {
  if (editor.ownerDocument.activeElement !== editor) editor.focus();
  const walker = editor.ownerDocument.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const index = node.textContent?.indexOf(text) ?? -1;
    if (index === -1) continue;
    editor.dispatchEvent(new Event('touchstart', { bubbles: true }));
    const selection = editor.ownerDocument.getSelection()!;
    const end = index + text.length;
    if (place === 'all') selection.setBaseAndExtent(node, index, node, end);
    else selection.collapse(node, place === 'start' ? index : end);
    editor.ownerDocument.dispatchEvent(new Event('selectionchange'));
    await settle();
    return;
  }
  throw new Error(`"${text}" is not in one text node of the editor`);
}

/** Select everything in `editor`, as Command or Control and A does. */
export async function selectAllIn(editor: HTMLElement): Promise<void> {
  await pressKey(editor, 'a', commandModifier());
}

/** Clear `editor` and type `text` in it. */
export async function replaceTextIn(editor: HTMLElement, text: string): Promise<void> {
  await selectAllIn(editor);
  await pressKey(editor, 'Backspace');
  await typeInto(editor, text);
}

/** Paste text, HTML, files or any of them into `editor`, as the clipboard delivers them. */
export async function pasteInto(
  editor: HTMLElement,
  data: { text?: string; html?: string; files?: File[] },
): Promise<Event> {
  const files = data.files ?? [];
  const strings = new Map<string, string>();
  if (data.text !== undefined) strings.set('text/plain', data.text);
  if (data.html !== undefined) strings.set('text/html', data.html);
  const items = [
    ...files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    ...[...strings.keys()].map((type) => ({ kind: 'string', type, getAsFile: () => null })),
  ];
  const clipboardData = {
    items,
    files,
    types: [...(files.length > 0 ? ['Files'] : []), ...strings.keys()],
    getData: (type: string) => strings.get(type) ?? '',
  };
  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
    clipboardData,
  });
  editor.dispatchEvent(paste);
  await settle();
  return paste;
}
