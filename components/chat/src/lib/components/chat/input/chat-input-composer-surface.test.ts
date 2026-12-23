/// <reference lib="dom" />
/**
 * The composer as one bordered surface: a header row for the host's agent select, the formatting
 * toolbar and the words of its shortcuts while the box has focus, attachments as tiles under a
 * count (a failed one with its reason beside it and the same cross to remove it), and a footer that
 * folds the host's controls into one when the composer is narrow and never wraps.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, mount, tick, unmount } from 'svelte';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import { pressKey, typeInto } from '@lostgradient/testing/content-editable';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { COMPOSER_FOLD_WIDTH } from './composer-controls.ts';

setupHappyDom();

const { fireEvent, cleanup, render } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./chat-input.svelte');
const { composerEditor } = await import('./rich-composer-test-support.ts');
const { default: FoldFixture } = await import('./chat-input-fold-fixture.svelte');

type ObserverCallback = (entries: ResizeObserverEntry[]) => void;
const observers: Array<{ callback: ObserverCallback; element: Element }> = [];
class FakeResizeObserver {
  readonly #callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.#callback = callback;
  }
  observe(element: Element): void {
    observers.push({ callback: this.#callback, element });
  }
  unobserve(): void {}
  disconnect(): void {}
}
const originalResizeObserver = globalThis.ResizeObserver;
let composerWidth = 900;
let restoreRectangle = (): void => {};

beforeEach(() => {
  observers.length = 0;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  restoreRectangle = stubPrototypeMethod(
    HTMLElement.prototype,
    'getBoundingClientRect',
    () => ({ width: composerWidth, height: 0 }) as DOMRect,
  );
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  globalThis.ResizeObserver = originalResizeObserver;
  restoreRectangle();
});

/** Tells every observer the composer is now `width` pixels wide. */
async function resizeTo(width: number): Promise<void> {
  composerWidth = width;
  for (const { callback } of observers) callback([]);
  await tick();
}

describe('the header row', () => {
  test('draws the host snippet inside the border, above the text', () => {
    const header = createRawSnippet(() => ({
      render: () => '<span data-testid="agent-select">Assistant</span>',
    }));
    const { container } = render(ChatInput, { id: 'surface-header', header });

    const form = container.querySelector('form.chat-input')!;
    const row = form.querySelector('.chat-input-header')!;
    expect(row.querySelector('[data-testid="agent-select"]')).not.toBeNull();
    expect(
      row.compareDocumentPosition(form.querySelector('.chat-input-editor')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('draws no row without a header snippet', () => {
    const { container } = render(ChatInput, { id: 'surface-no-header' });
    expect(container.querySelector('.chat-input-header')).toBeNull();
  });
});

describe('a narrow composer', () => {
  test('spends a spacing step less on its sides, by its own width, after the rules it narrows', async () => {
    const text = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const source = text.replace(/\s+/g, ' ');
    const narrowing =
      '@container (max-inline-size: 30rem) { .chat-input-editor :global(.ProseMirror), .chat-input-placeholder { padding-inline: var(--cinder-space-2); } .chat-input-footer { padding-inline: var(--cinder-space-1-5); } }';
    const at = source.indexOf(narrowing);
    expect(at).toBeGreaterThan(-1);
    // A container query adds no specificity, so it must come after the base rules it narrows.
    for (const base of [
      '.chat-input-editor :global(.ProseMirror), .chat-input-placeholder { padding-block:',
      '.chat-input-footer { display: flex;',
    ]) {
      const baseAt = source.indexOf(base);
      expect(baseAt, base).toBeGreaterThan(-1);
      expect(baseAt, base).toBeLessThan(at);
    }
  });
});

describe('the formatting row', () => {
  test('holds the toolbar and the words of the shortcuts, above the text', () => {
    const { container } = render(ChatInput, { id: 'surface-format', formattingToolbar: true });

    const row = container.querySelector('.chat-input-format')!;
    expect(row.querySelector('[role="toolbar"]')?.getAttribute('aria-label')).toBe('Formatting');
    // Each shortcut is its own element, spaced apart, never joined by a separator glyph.
    expect(
      [...(row.querySelector('.chat-input-format-hint')?.children ?? [])].map(
        (shortcut) => shortcut.textContent,
      ),
    ).toEqual(['⌘B bold', '⌘I italic', '⌘E code', '⌘⇧K link']);
    expect(row.querySelector('.chat-input-format-hint')?.textContent).not.toContain(
      String.fromCodePoint(0xb7),
    );
    expect(row.querySelector('.chat-input-format-hint')?.getAttribute('aria-hidden')).toBe('true');
    // The toolbar left the footer: it is not beside attach and Send any more.
    expect(container.querySelector('.chat-input-footer [role="toolbar"]')).toBeNull();
    expect(
      row.compareDocumentPosition(container.querySelector('.chat-input-editor')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('the link button names Cmd or Ctrl with Shift and K', () => {
    const { getByRole } = render(ChatInput, { id: 'surface-link', formattingToolbar: true });
    expect(getByRole('button', { name: 'Link' }).getAttribute('aria-keyshortcuts')).toBe(
      'Meta+Shift+K Control+Shift+K',
    );
  });

  test('is drawn only once the box or the row has focus, and stays while focus is in the composer', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    expect(source).toMatch(/\.chat-input-format\s*\{[^}]*display:\s*none;/);
    expect(source).toMatch(
      /\.chat-input\[data-formatting-open\] \.chat-input-format\s*\{\s*display:\s*flex;/,
    );
  });

  test('opens for the box, not for a control the host puts in the composer, so that control stays where a click found it', async () => {
    const { container, getByRole } = render(ChatInput, {
      id: 'surface-open',
      formattingToolbar: true,
      header: createRawSnippet(() => ({
        render: () => '<button type="button" data-testid="host-control">Agent</button>',
      })),
    });
    const form = container.querySelector('form')!;
    const control = container.querySelector<HTMLElement>('[data-testid="host-control"]')!;
    const box = await composerEditor(container);
    expect(form.hasAttribute('data-formatting-open')).toBe(false);

    // The host's control takes focus: the row stays closed, so nothing moves under the pointer.
    control.focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(false);

    // The box takes focus: the row opens, and stays open while focus moves on inside the composer.
    box.focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);
    control.focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);
    getByRole('button', { name: 'Bold' }).focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    // Focus leaves the composer: the row closes.
    box.blur();
    control.blur();
    getByRole('button', { name: 'Bold' }).blur();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(false);
  });

  test('closes when a press elsewhere takes focus away only once the press is over, so the click it makes still lands', async () => {
    const { container } = render(ChatInput, { id: 'surface-press', formattingToolbar: true });
    const form = container.querySelector('form')!;
    const box = await composerEditor(container);
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    box.focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    // The press goes down on a button elsewhere on the page, which takes focus from the box: the row
    // would give its height back and move that button before the click, so it stays open.
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    elsewhere.focus();
    await tick();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    // The press is over: the click is delivered first, then the row closes.
    document.dispatchEvent(new Event('pointerup', { bubbles: true }));
    expect(form.hasAttribute('data-formatting-open')).toBe(true);
    await waitUntil(() => !form.hasAttribute('data-formatting-open'));
    expect(form.hasAttribute('data-formatting-open')).toBe(false);
    elsewhere.remove();
  });

  test('opens when the text box takes focus, not when a header control does, and stays while focus moves inside the composer', async () => {
    // The row opens above the text and the composer grows upward, so a header control that opened
    // it would move out from under the pointer before mouseup and its click would be lost.
    const header = createRawSnippet(() => ({
      render: () => '<button type="button" data-testid="agent-select">Assistant</button>',
    }));
    const { container, getByTestId } = render(ChatInput, {
      id: 'surface-focus',
      formattingToolbar: true,
      header,
    });
    const form = container.querySelector('form.chat-input')!;
    const select = getByTestId('agent-select');
    const editor = await composerEditor(container);

    await fireEvent.focusIn(select);
    expect(form.hasAttribute('data-formatting-open')).toBe(false);

    await fireEvent.focusIn(editor);
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    // Focus moving to the header's control within the composer keeps the row, so nothing moves.
    await fireEvent.focusOut(editor, { relatedTarget: select });
    await fireEvent.focusIn(select);
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    await fireEvent.focusOut(select, { relatedTarget: document.body });
    expect(form.hasAttribute('data-formatting-open')).toBe(false);
  });

  test('opens for a focus asked for before the editor loads, so the composer is the same box once the editor has mounted', async () => {
    // A composer centered in its surface moves up by half the row's height when the row opens, so
    // a row that opened only when the editor's focus landed moved the whole block after first paint
    // (COR-3205: the "Starting from Workflows" chip sat under the composer's top edge).
    const { container, component } = render(ChatInput, {
      id: 'surface-early-focus',
      formattingToolbar: true,
    });
    const form = container.querySelector('form.chat-input')!;
    expect(container.querySelector('.chat-input-editor[data-ready]')).toBeNull();
    expect(form.hasAttribute('data-formatting-open')).toBe(false);

    (component as unknown as { focus(): void }).focus();
    await tick();
    expect(container.querySelector('.chat-input-editor[data-ready]')).toBeNull();
    expect(form.hasAttribute('data-formatting-open')).toBe(true);

    const editor = await composerEditor(container);
    await waitUntil(() => document.activeElement === editor, { message: 'the focus to land' });
    expect(form.hasAttribute('data-formatting-open')).toBe(true);
  });

  test('draws no row for an early focus request unless the toolbar is on', async () => {
    const { container, component } = render(ChatInput, { id: 'surface-early-no-format' });
    (component as unknown as { focus(): void }).focus();
    await tick();
    expect(container.querySelector('form.chat-input')!.hasAttribute('data-formatting-open')).toBe(
      false,
    );
    await composerEditor(container);
  });

  test('draws no row unless the toolbar is on', () => {
    const { container } = render(ChatInput, { id: 'surface-no-format' });
    expect(container.querySelector('.chat-input-format')).toBeNull();
  });
});

describe('the controls snippet is told when the composer is narrow', () => {
  function mountWithControls(): { target: HTMLElement } {
    const target = document.createElement('div');
    document.body.append(target);
    mount(FoldFixture, { target, props: { id: 'surface-fold' } });
    return { target };
  }

  const reading = (target: HTMLElement) =>
    target.querySelector('[data-testid="controls"]')?.textContent;

  test('an empty footer has no controls to measure or fold', async () => {
    composerWidth = 340;
    const { container } = render(ChatInput, { id: 'surface-empty', allowAttachments: false });
    await tick();
    const footer = container.querySelector('.chat-input-footer-left')!;
    expect(observers.some(({ element }) => element === footer)).toBe(false);
    expect(container.querySelector('form.chat-input')!.hasAttribute('data-controls-folded')).toBe(
      false,
    );
  });

  test('a wide composer gets the full row', async () => {
    composerWidth = COMPOSER_FOLD_WIDTH * 16 + 100;
    const { target } = mountWithControls();
    await tick();
    expect(reading(target)).toBe('full');
  });

  test('a narrow composer is folded, and one that widens again is not', async () => {
    composerWidth = 340;
    const { target } = mountWithControls();
    await tick();
    expect(reading(target)).toBe('folded');

    await resizeTo(COMPOSER_FOLD_WIDTH * 16 + 1);
    expect(reading(target)).toBe('full');

    await resizeTo(COMPOSER_FOLD_WIDTH * 16 - 1);
    expect(reading(target)).toBe('folded');
  });

  test('the footer never wraps and its controls are touch-sized on a phone-width composer', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    expect(source).toMatch(/\.chat-input-footer-left\s*\{[^}]*flex-wrap:\s*nowrap;/);
    // Buttons are painted compact: Cinder's hit area reaches 44px, so no rule inflates their face.
    expect(source).not.toMatch(/\.chat-input-footer :global\(\.cinder-button\)\s*\{/);
  });

  test('the attachment strip wraps its chips instead of scrolling or clipping them (round three)', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const strip = source.match(/\.chat-input-attachments\s*\{[^}]*\}/)?.[0];
    expect(strip).toMatch(/flex-flow: row wrap;/);
    expect(strip).not.toMatch(/overflow/);
    expect(strip).not.toMatch(/scrollbar-width/);
    expect(source).not.toContain('mask-image');
    // Nothing counts, caps or reveals the files: every chip is on screen.
    expect(source).not.toContain('chat-input-attachment-summary');
    expect(source).not.toContain('chat-input-attachment-more');
    expect(source).not.toContain('chat-input-attachment-scroll-cue');
    expect(source).not.toContain('data-expanded');
    expect(source).not.toContain('wholeAttachmentRows');
  });

  test('Attach and Send keep a compact face with the 44px hit area from Cinder, and the one-row form is the default', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    expect(source).not.toMatch(
      /\.chat-input-footer :global\(\.cinder-button\) \{\s*min-block-size/,
    );
    expect(source).toContain('data-single-row=');
    expect(source).not.toContain('data-queueing-compact');
  });
});

describe('attachments', () => {
  const png = (name: string, bytes = 240 * 1024) =>
    new File([new Uint8Array(bytes)], name, { type: 'image/png' });

  function mountInput(props: Record<string, unknown> = {}) {
    const target = document.createElement('div');
    document.body.append(target);
    const instance = mount(ChatInput, { target, props: { id: 'surface-files', ...props } });
    return { target, instance };
  }

  test('an attached file is a removable chip: a glyph, its name and Remove, with no size or badge', async () => {
    const { target, instance } = mountInput();
    instance.addFiles([png('refund-photo.png')]);
    await tick();

    const chip = target.querySelector('.chat-attachment-preview')!;
    expect(chip.textContent?.replace(/\s+/g, ' ').trim()).toBe('refund-photo.png');
    const filename = chip.querySelector<HTMLElement>('.chat-attachment-preview-name');
    expect(filename?.textContent).toBe('refund-photo.png');
    expect(chip.getAttribute('title')).toBe('refund-photo.png');
    expect(chip.querySelector('button[aria-label="Remove refund-photo.png"]')).not.toBeNull();
    expect(target.querySelector('.chat-input-attachment-reason')).toBeNull();
    unmount(instance);
  });

  test('the attachment strip sits above the text and before the controls', async () => {
    const { target, instance } = mountInput();
    instance.addFiles([png('refund-photo.png')]);
    await tick();

    const list = target.querySelector('[aria-label="Attached files"]')!;
    expect(
      list.compareDocumentPosition(target.querySelector('.chat-input-editor')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      list.compareDocumentPosition(target.querySelector('.chat-input-footer')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    unmount(instance);
  });

  test('renders host-provided attachment labels in visible and accessible controls', async () => {
    const { target, instance } = mountInput({
      labels: {
        attachedFiles: 'Angehängte Dateien',
        retryAttachment: 'Erneut versuchen',
        retryAttachmentAccessible: (name: string) => `Erneut versuchen: ${name}`,
        removeAttachment: 'Entfernen',
        removeAttachmentAccessible: (name: string) => `Entfernen: ${name}`,
        attachmentFailureTooLarge: (name: string, limit: string | undefined) =>
          `${name} ist größer als ${limit ?? 'das Limit'}.`,
        attachmentFailureTooLargeMany: (count: number) => `${count} Dateien nicht hochgeladen`,
        retryAllAttachments: 'Alle erneut versuchen',
        removeAllFailedAttachments: 'Alle fehlgeschlagenen entfernen',
      },
      maxFileSize: 100,
    });
    instance.addFiles([png('foto-0.png')]);
    await tick();

    expect(target.querySelector('[aria-label="Angehängte Dateien"]')).not.toBeNull();
    expect(target.querySelector('button[aria-label="Entfernen: foto-0.png"]')).not.toBeNull();
    expect(target.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      'foto-0.png ist größer als 100 B.',
    );
    // One file: a glyph named for the file in the host's words, with no words of its own.
    const lineAction = target.querySelector('.chat-input-attachment-reason button');
    expect(lineAction?.getAttribute('aria-label')).toBe('Entfernen: foto-0.png');
    expect(lineAction?.textContent?.trim()).toBe('');
    instance.addFiles([png('foto-1.png')]);
    await tick();
    expect(target.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      '2 Dateien nicht hochgeladen',
    );
    expect(target.querySelector('.chat-input-attachment-reason button')?.textContent?.trim()).toBe(
      'Alle fehlgeschlagenen entfernen',
    );
    unmount(instance);
  });

  test('renders host-provided composer labels', () => {
    const { target, instance } = mountInput({
      labels: {
        composer: 'Nachricht verfassen',
        sendMessage: 'Nachricht senden',
      },
    });

    expect(target.querySelector('form')?.getAttribute('aria-label')).toBe('Nachricht verfassen');
    expect(target.querySelector('[data-chat-send]')?.getAttribute('aria-label')).toBe(
      'Nachricht senden',
    );
    unmount(instance);
  });

  test('a refused file keeps its chip, with its reason in the one line and only the cross to remove it', async () => {
    const { target, instance } = mountInput({
      maxFileSize: 100,
      formatAttachmentError: () => 'Can’t attach: 240 KB is over the 100 B limit.',
    });
    instance.addFiles([png('photo.png')]);
    await tick();

    const item = target.querySelector('[data-attachment-state="error"]')!;
    expect(item.querySelector('.chat-attachment-preview')?.textContent?.trim()).toBe('photo.png');
    // The host's words are the chip's tooltip; the line under the strip says what happened.
    expect(item.querySelector('.chat-attachment-preview')?.getAttribute('title')).toBe(
      'photo.png. Can’t attach: 240 KB is over the 100 B limit.',
    );
    expect(target.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      'photo.png is over the 100\u00a0B limit.',
    );
    // A file the composer refused cannot be retried; it is removed with the same cross as any tile.
    expect(item.querySelector('button[aria-label="Retry photo.png"]')).toBeNull();
    const remove = item.querySelector<HTMLButtonElement>('button[aria-label="Remove photo.png"]')!;
    expect(remove.classList.contains('chat-input-attachment-remove')).toBe(true);

    await fireEvent.click(remove);
    expect(target.querySelector('[aria-label="Attached files"]')).toBeNull();
    unmount(instance);
  });

  test('a failed file stays out of the message while Send keeps text available', async () => {
    const submissions: unknown[] = [];
    const { target, instance } = mountInput({
      maxFileSize: 100,
      onsubmit: (message: { content: unknown }) => submissions.push(message.content),
    });
    instance.addFiles([png('photo.png')]);
    await tick();
    const editor = await composerEditor(target);
    await typeInto(editor, 'Please refund order 4471.');
    await tick();

    const send = target.querySelector<HTMLButtonElement>('[data-chat-send]')!;
    expect(send.disabled).toBe(false);
    const reason = target.querySelector<HTMLElement>('.chat-input-attachment-reason')!;
    const words = reason.querySelector<HTMLElement>('.chat-input-attachment-reason-text')!;
    expect(words.textContent).toBe('photo.png is over the 100\u00a0B limit.');
    // The recovery notice identifies the omitted file while Send remains available.
    expect(send.getAttribute('aria-describedby')?.split(' ')).toContain(words.id);
    expect(reason.contains(words)).toBe(true);
    expect(target.querySelector('.chat-input-attachment-strip')?.contains(reason)).toBe(true);
    // The line is the only failure text: nothing says "Retry or remove N files to send" any more.
    expect(target.textContent).not.toContain('Retry or remove');

    await pressKey(editor, 'Enter');
    await tick();
    expect(submissions).toEqual(['Please refund order 4471.']);
    expect(target.querySelector('[data-chat-attachment-omitted]')?.textContent).toBe(
      'Sent without photo.png.',
    );

    // The submitted text clears its omitted attachment and the recovery notice.
    expect(target.querySelector('.chat-input-attachment-reason')).toBeNull();
    expect(target.querySelector('[aria-label="Attached files"]')).toBeNull();
    unmount(instance);
  });

  test('sends ready attachments while naming failed attachments it leaves out', async () => {
    const sent: Array<{ content: unknown; attachments: unknown[] }> = [];
    const { target, instance } = mountInput({
      maxFileSize: 100,
      onsubmit: (message: { content: unknown }, attachments: unknown[]) =>
        sent.push({ content: message.content, attachments }),
    });
    const small = new File([new Uint8Array(4)], 'small.png', { type: 'image/png' });
    instance.addFiles([small, png('failed.png')]);
    await tick();
    const editor = await composerEditor(target);
    await typeInto(editor, 'Keep the valid image.');
    await pressKey(editor, 'Enter');
    await tick();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('Keep the valid image.');
    expect(sent[0]?.attachments).toHaveLength(1);
    expect(target.querySelector('[data-chat-attachment-omitted]')?.textContent).toBe(
      'Sent without failed.png.',
    );
    unmount(instance);
  });

  test('the upload failure is the standard danger notice: its glyph, the name as a token, the action in its slot', async () => {
    const { target, instance } = mountInput({ maxFileSize: 100 });
    instance.addFiles([png('photo.png')]);
    await tick();

    const notice = target.querySelector<HTMLElement>('.chat-input-attachment-reason')!;
    // The same Callout every chat notice is, in its danger tone, under the chips and not live.
    expect(notice.classList.contains('cinder-callout')).toBe(true);
    expect(notice.getAttribute('data-cinder-variant')).toBe('danger');
    expect(notice.getAttribute('role')).toBe('note');
    expect(notice.hasAttribute('aria-live')).toBe(false);
    expect(notice.querySelector('.cinder-callout__icon svg')).not.toBeNull();
    const list = target.querySelector('[aria-label="Attached files"]')!;
    expect(list.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The file's name is the inset token inside the words, and the words around it are text.
    const token = notice.querySelector('.chat-input-attachment-reason-name')!;
    expect(token.textContent).toBe('photo.png');
    expect(token.getAttribute('title')).toBe('photo.png');
    expect(notice.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      'photo.png is over the 100\u00a0B limit.',
    );
    // The action is in the Callout's action slot, a glyph named for the file.
    const action = notice.querySelector<HTMLButtonElement>('.cinder-callout__action button')!;
    expect(action.getAttribute('aria-label')).toBe('Remove photo.png');
    expect(action.textContent?.trim()).toBe('');
    unmount(instance);
  });

  test('several failures say how many, in one line under the strip, and no file is counted (C#16)', async () => {
    const { target, instance } = mountInput({ maxFileSize: 1024 });
    instance.addFiles([png('small.png', 10), png('big.png'), png('bigger.png')]);
    await tick();

    expect(target.querySelector('.chat-input-attachment-reason-text')?.textContent).toBe(
      '2\u00a0files are over the 1\u00a0KB limit.',
    );
    expect(target.querySelectorAll('.chat-input-attachment-reason')).toHaveLength(1);
    expect(target.textContent).not.toContain('3 files');
    expect(target.textContent).not.toContain('need attention');
    unmount(instance);
  });

  test('a long list is one row of every chip: nothing is capped, counted or revealed', async () => {
    const { target, instance } = mountInput();
    instance.addFiles(
      Array.from({ length: 14 }, (_, index) => png(`page-${String(index + 1)}.png`, 10)),
    );
    await tick();

    const list = target.querySelector<HTMLElement>('[aria-label="Attached files"]')!;
    expect(list.querySelectorAll('li')).toHaveLength(14);
    expect(list.hasAttribute('data-expanded')).toBe(false);
    expect(target.querySelector('.chat-input-attachment-more')).toBeNull();
    expect(target.querySelector('.chat-input-attachment-reason')).toBeNull();
    // Every file can be removed, and Send stays a control of the composer.
    expect(target.querySelector('[aria-label="Remove page-14.png"]')).not.toBeNull();
    expect(target.querySelector('[data-chat-send]')).not.toBeNull();
    unmount(instance);
  });
});

describe('the compact composer', () => {
  test('is marked compact, and Send becomes Stop with the field disabled while a reply streams', async () => {
    const idle = render(ChatInput, {
      props: {
        id: 'compact',
        compact: true,
        placeholder: 'Send a test message',
        onsubmit: () => {},
      },
    } as never);
    const form = idle.container.querySelector('form.chat-input');
    expect(form?.hasAttribute('data-compact')).toBe(true);
    expect(idle.container.querySelector('.chat-input-placeholder')?.textContent?.trim()).toBe(
      'Send a test message',
    );
    expect(idle.container.querySelector('.chat-input-send')?.hasAttribute('data-stop')).toBe(false);
    idle.unmount();

    const streaming = render(ChatInput, {
      props: {
        id: 'compact-streaming',
        compact: true,
        sending: true,
        disabled: true,
        onstop: () => {},
        onsubmit: () => {},
      },
    } as never);
    expect(streaming.container.querySelector('.chat-input-send')?.hasAttribute('data-stop')).toBe(
      true,
    );
    const editor = await composerEditor(streaming.container);
    expect(editor.getAttribute('aria-disabled')).toBe('true');
    expect(editor.getAttribute('contenteditable')).toBe('false');
  });

  test('a composer that is not compact carries no such mark', () => {
    const { container } = render(ChatInput, {
      props: { id: 'regular', onsubmit: () => {} },
    } as never);
    expect(container.querySelector('form.chat-input')?.hasAttribute('data-compact')).toBe(false);
  });
});
