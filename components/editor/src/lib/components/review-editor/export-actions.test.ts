/**
 * What `ExportActions` shows for each way the shared clipboard helper can end: a modern write, the
 * legacy selection fallback, and a refused copy.
 */

/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/svelte');
const { default: ExportActions } = await import('./export-actions.svelte');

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
  return render(ExportActions, {
    id: 'export-actions-copy',
    onexportsummary: () => 'summary text',
    onexportjson: () => '{}',
    onexportdiff: () => 'diff text',
  });
}

async function chooseSummary(view: ReturnType<typeof mountActions>): Promise<void> {
  await fireEvent.click(view.getByRole('button', { name: 'Copy as' }));
  await fireEvent.click(await view.findByText('Summary (for LLM)'));
}

function announcement(view: ReturnType<typeof mountActions>): string {
  return view.container.querySelector('[aria-live="polite"]')?.textContent?.trim() ?? '';
}

describe('ExportActions copy outcomes', () => {
  test('a modern clipboard write confirms the item and announces it politely', async () => {
    const writeText = mock(async (_text: string) => undefined);
    stubWriteText(writeText);
    const view = mountActions();

    await chooseSummary(view);

    await waitFor(() => expect(announcement(view)).toBe('Copied Summary (for LLM)'));
    expect(writeText).toHaveBeenCalledWith('summary text');
  });

  test('the legacy selection fallback confirms the copy when the clipboard write is refused', async () => {
    stubWriteText(async () => {
      throw new Error('denied');
    });
    const execCommand = mock((_command: string) => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    const view = mountActions();

    await chooseSummary(view);

    await waitFor(() => expect(announcement(view)).toBe('Copied Summary (for LLM)'));
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });

  test.each([
    ['succeeds', true],
    ['is refused', false],
  ] as const)(
    'a copy that %s moves focus nowhere but, at most, back to the trigger',
    async (_outcome, copied) => {
      stubWriteText(async () => {
        throw new Error('denied');
      });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => copied });
      const view = mountActions();
      const trigger = view.getByRole('button', { name: 'Copy as' });
      await fireEvent.click(trigger);
      const item = await view.findByText('Summary (for LLM)');
      const focus = spyOn(HTMLElement.prototype, 'focus');
      try {
        await fireEvent.click(item);
        await waitFor(() => expect(announcement(view) !== '' || !copied).toBe(true));
        for (const target of focus.mock.contexts) expect(target).toBe(trigger);
        expect(announcement(view)).toBe(copied ? 'Copied Summary (for LLM)' : '');
      } finally {
        focus.mockRestore();
      }
    },
  );

  test('a refused copy shows no confirmation', async () => {
    stubWriteText(async () => {
      throw new Error('denied');
    });
    const execCommand = mock((_command: string) => false);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    const view = mountActions();

    await chooseSummary(view);

    await waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'));
    expect(announcement(view)).toBe('');
    expect(view.queryByText('Copied!')).toBeNull();
  });
});

describe('the export trigger names itself in sight', () => {
  test('draws the word "Copy as" beside the glyph, not only for assistive technology', () => {
    const view = mountActions();
    const trigger = view.getByRole('button', { name: 'Copy as' });
    const label = trigger.querySelector('.export-trigger-label');
    expect(label?.textContent).toBe('Copy as');
    expect(label?.classList.contains('cinder-sr-only')).toBe(false);
  });
});
