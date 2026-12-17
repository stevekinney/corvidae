/**
 * What `ConversationExportActions` shows and reports for each way the shared clipboard helper can
 * end: a modern write, the legacy selection fallback, and a refused copy.
 */

/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { createConversationHistory } from '../builders.ts';

setupHappyDom();

const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/svelte');
const { default: ConversationExportActions } = await import('./conversation-export-actions.svelte');

let originalClipboard: Clipboard | undefined;
let originalExecCommand: PropertyDescriptor | undefined;

beforeEach(() => {
  originalClipboard = globalThis.navigator.clipboard;
  originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  if (originalClipboard) {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    });
  } else {
    Reflect.deleteProperty(globalThis.navigator, 'clipboard');
  }
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else Reflect.deleteProperty(document, 'execCommand');
});

function stubWriteText(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

function mountActions() {
  const onexported = mock((_format: string) => undefined);
  const onexportfailed = mock((_format: string, _message: string) => undefined);
  const conversation = createConversationHistory({ id: 'export-copy' });
  const view = render(ConversationExportActions, {
    props: { id: 'export-copy-actions', conversation, onexported, onexportfailed },
  });
  return { ...view, onexported, onexportfailed };
}

async function chooseMarkdown(view: ReturnType<typeof mountActions>): Promise<void> {
  await fireEvent.click(view.getByRole('button', { name: 'Copy conversation' }));
  await fireEvent.click(await view.findByText('Copy as Markdown'));
}

describe('ConversationExportActions copy outcomes', () => {
  test('a modern clipboard write confirms the item and announces it politely', async () => {
    const writeText = mock(async (_text: string) => undefined);
    stubWriteText(writeText);
    const view = mountActions();

    await chooseMarkdown(view);

    await waitFor(() => expect(view.onexported).toHaveBeenCalledWith('markdown'));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe(
      'Copied as Markdown',
    );
    expect(view.onexportfailed).not.toHaveBeenCalled();
  });

  test('the legacy selection fallback still counts as a copy when the clipboard write is refused', async () => {
    stubWriteText(async () => {
      throw new Error('denied');
    });
    const execCommand = mock((_command: string) => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    const view = mountActions();

    await chooseMarkdown(view);

    await waitFor(() => expect(view.onexported).toHaveBeenCalledWith('markdown'));
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe(
      'Copied as Markdown',
    );
  });

  test('a refused copy reports the failure and announces nothing', async () => {
    stubWriteText(async () => {
      throw new Error('denied');
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    const view = mountActions();

    await chooseMarkdown(view);

    await waitFor(() =>
      expect(view.onexportfailed).toHaveBeenCalledWith(
        'markdown',
        'Clipboard access denied. Please copy manually.',
      ),
    );
    expect(view.onexported).not.toHaveBeenCalled();
    expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe('');
  });
});

describe('the export trigger names itself', () => {
  test('shows the word Copy beside its glyph, and its accessible name still contains it', () => {
    const { getByRole } = render(ConversationExportActions, {
      id: 'export-label',
      conversation: createConversationHistory(),
    });
    const trigger = getByRole('button', { name: 'Copy conversation' });
    expect(trigger.textContent?.trim()).toContain('Copy');
  });
});
