/// <reference lib="dom" />
/**
 * The popover wired to Chat's rich text composer, as the slash commands example wires it: typing
 * the trigger opens the list, and Enter picks a command once and sends nothing.
 */
import { afterEach, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { pressKey, typeInto } from '@lostgradient/testing/content-editable';

setupHappyDom();

const { render, cleanup, waitFor } = await import('@testing-library/svelte');
const { default: SlashCommandsExample } = await import('./examples/slash-commands.example.svelte');
const { composerEditor } = await import('../chat/input/rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

test('Enter on an open list picks the command into the composer once and sends nothing', async () => {
  const { container } = render(SlashCommandsExample, { mountIdPrefix: 'slash' });
  const editor = await composerEditor(container);

  // The popover's own list; the editor keeps a hidden list of its own for template placeholders.
  const commandList = (): HTMLElement | null =>
    document.getElementById('slash-slash-command-listbox');
  await typeInto(editor, '/');
  await waitFor(() => expect(commandList() === null).toBe(false));
  expect(editor.getAttribute('aria-expanded')).toBe('true');
  expect(editor.hasAttribute('aria-multiline')).toBe(false);

  await pressKey(editor, 'Enter');
  await tick();

  // Booleans, not elements: a failed match on an element serializes the whole window.
  await waitFor(() => expect(container.textContent).toContain('Selected: Help'));
  await waitFor(() => expect(editor.textContent).toBe('/help '));
  expect(container.querySelector('.chat-message--user, [data-role="user"]') === null).toBe(true);
  await waitFor(() => expect(commandList() === null).toBe(true));
  expect(editor.getAttribute('aria-expanded')).toBe('false');
});
