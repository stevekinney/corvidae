/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render, waitFor } = await import('@testing-library/svelte');
const { default: SlashCommandsExample } = await import('./slash-commands.example.svelte');

afterEach(cleanup);

test('opens with the command list already showing, so a snapshot shows the popover', async () => {
  render(SlashCommandsExample);

  await waitFor(() => {
    // The popover's own list; the editor keeps a hidden list of its own for template placeholders.
    const listbox = document.body.querySelector('[role="listbox"][id$="slash-command-listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox?.textContent).toContain('New conversation');
  });
});
