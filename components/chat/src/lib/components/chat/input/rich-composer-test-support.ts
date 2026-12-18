/**
 * Finding the composer's rich text editor in a test: it loads after the composer mounts, so a
 * test waits for it before driving it with `@lostgradient/testing/content-editable`.
 */
import { tick } from 'svelte';

import { waitUntil } from '@lostgradient/testing';
import { pressKey, replaceTextIn } from '@lostgradient/testing/content-editable';

const EDITOR_SELECTOR = '.chat-input-editor[data-ready] .ProseMirror';

/** The composer's editable element in `root` once its editor has loaded, without waiting. */
function loadedComposerEditor(root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(EDITOR_SELECTOR);
}

/** Wait for the composer's editor in `root` to load, and return its editable element. */
export async function composerEditor(root: ParentNode = document): Promise<HTMLElement> {
  await waitUntil(() => loadedComposerEditor(root) !== null, {
    message: 'the composer editor to load',
  });
  await tick();
  return loadedComposerEditor(root)!;
}

/**
 * The plain text the composer in `root` holds, one paragraph per block with a blank line between,
 * which is its Markdown while it holds no formatting.
 */
export async function composerText(root: ParentNode = document): Promise<string> {
  const editor = await composerEditor(root);
  return [...editor.children].map((block) => block.textContent ?? '').join('\n\n');
}

/** Whether the composer in `root` is disabled. */
export async function composerDisabled(root: ParentNode = document): Promise<boolean> {
  const editor = await composerEditor(root);
  return editor.getAttribute('aria-disabled') === 'true';
}

/** Replace what the composer in `root` holds with `text`, typed, and press Enter. */
export async function sendFromComposer(root: ParentNode, text: string): Promise<HTMLElement> {
  const editor = await composerEditor(root);
  await replaceTextIn(editor, text);
  await pressKey(editor, 'Enter');
  await tick();
  return editor;
}
