/**
 * What copying a message writes. `ChatMessage` hands its text and an HTML rendering to CopyButton,
 * which writes both through the shared clipboard helper; when the rich write is unavailable or is
 * refused, the text still reaches the clipboard through `writeText`.
 */

/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { fireEvent, render, cleanup, waitFor } = await import('@testing-library/svelte');
const { default: ChatMessage } = await import('./chat-message.svelte');

class TestClipboardItem {
  constructor(readonly values: Record<string, Blob | Promise<Blob>>) {}
}

let originalClipboard: Clipboard | undefined;
let originalClipboardItem: PropertyDescriptor | undefined;

beforeEach(() => {
  originalClipboard = globalThis.navigator.clipboard;
  originalClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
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
  if (originalClipboardItem)
    Object.defineProperty(globalThis, 'ClipboardItem', originalClipboardItem);
  else Reflect.deleteProperty(globalThis, 'ClipboardItem');
});

function stubClipboard(clipboard: {
  write?: (items: TestClipboardItem[]) => Promise<void>;
  writeText: (text: string) => Promise<void>;
}): void {
  Object.defineProperty(globalThis, 'ClipboardItem', {
    configurable: true,
    value: TestClipboardItem,
  });
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: clipboard,
  });
}

function mountMessage() {
  return render(ChatMessage, {
    props: {
      presentation: 'transcript',
      message: {
        id: 'copy-1',
        role: 'user',
        content: 'Look up <order> 4398 & "the same" carrier.',
        createdAt: '2026-11-02T16:45:00.000Z',
        metadata: {},
        hidden: false,
      },
    },
  } as never);
}

describe('copying a message', () => {
  test('writes the text and its escaped HTML as one clipboard item', async () => {
    const write = mock(async (_items: TestClipboardItem[]) => undefined);
    const writeText = mock(async (_text: string) => undefined);
    stubClipboard({ write, writeText });
    const { getByRole } = mountMessage();

    await fireEvent.click(getByRole('button', { name: 'Copy' }));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const values = write.mock.calls[0]?.[0][0]?.values ?? {};
    expect(await (values['text/plain'] as Blob).text()).toBe(
      'Look up <order> 4398 & "the same" carrier.',
    );
    const html = await (values['text/html'] as Blob).text();
    expect(html).toContain('data-cinder-chat-message');
    expect(html).toContain('Look up &lt;order&gt; 4398 &amp; "the same" carrier.');
    expect(writeText).not.toHaveBeenCalled();
  });

  test('falls back to writeText when the clipboard cannot write rich content', async () => {
    const writeText = mock(async (_text: string) => undefined);
    stubClipboard({ writeText });
    const { getByRole } = mountMessage();

    await fireEvent.click(getByRole('button', { name: 'Copy' }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('Look up <order> 4398 & "the same" carrier.'),
    );
  });

  test('falls back to writeText when the rich write is refused', async () => {
    const write = mock(async (_items: TestClipboardItem[]) => {
      throw new Error('denied');
    });
    const writeText = mock(async (_text: string) => undefined);
    stubClipboard({ write, writeText });
    const { getByRole } = mountMessage();

    await fireEvent.click(getByRole('button', { name: 'Copy' }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('Look up <order> 4398 & "the same" carrier.'),
    );
    expect(write).toHaveBeenCalled();
  });
});
