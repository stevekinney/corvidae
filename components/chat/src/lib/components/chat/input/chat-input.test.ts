/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { mount, tick, unmount } from 'svelte';
import { compile } from 'svelte/compiler';

import { setupHappyDom } from '@lostgradient/testing';
import {
  commandModifier,
  pasteInto,
  pressKey,
  replaceTextIn,
  selectText,
  typeInto,
} from '@lostgradient/testing/content-editable';
import { quietFor } from '@lostgradient/testing/wait-until';
import type { MessageInput } from '../conversation-model.ts';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./chat-input.svelte');
const { composerEditor } = await import('./rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

test('server compilation does not retain lifecycle hooks from the external Svelte runtime', async () => {
  const sourcePath = resolve(import.meta.dir, 'chat-input.svelte');
  const source = await Bun.file(sourcePath).text();
  const serverCode = compile(source, {
    filename: sourcePath,
    generate: 'server',
    runes: true,
  }).js.code;
  const clientCode = compile(source, {
    filename: sourcePath,
    generate: 'client',
    runes: true,
  }).js.code;
  const actionRegistrationMarker = '$.user_effect(';

  expect(clientCode).toContain(actionRegistrationMarker);
  expect(serverCode).not.toContain(actionRegistrationMarker);
  expect(serverCode).not.toContain('onDestroy');
});

describe('ChatInput', () => {
  test('uses a non-empty default accessible label for blank composer labels', async () => {
    const { container } = render(ChatInput, {
      id: 'blank-composer-label',
      composerLabel: '   ',
    });

    const composer = await composerEditor(container);
    expect(composer.getAttribute('aria-label')).toBe('Message');
  });

  test('marks the editor disabled only for the disabled prop', async () => {
    const { container } = render(ChatInput, {
      id: 'disabled-composer',
      disabled: true,
    });

    const composer = await composerEditor(container);
    expect(composer.getAttribute('aria-disabled')).toBe('true');
    expect(composer.getAttribute('contenteditable')).toBe('false');
    expect(composer.hasAttribute('aria-readonly')).toBe(true);
  });

  test('keeps the composer editable and focusable while sending', async () => {
    const { container } = render(ChatInput, {
      id: 'sending-composer',
      sending: true,
    });

    const composer = await composerEditor(container);
    expect(composer.hasAttribute('aria-disabled')).toBe(false);
    expect(composer.getAttribute('contenteditable')).toBe('true');
    expect(composer.getAttribute('tabindex')).toBe('0');
  });

  test('keeps the send trigger stable when it becomes Stop and routes one click only to onstop', async () => {
    let submitCount = 0;
    let stopCount = 0;
    const props = {
      id: 'stable-stop-trigger',
      value: 'ready to send',
      onsubmit: () => {
        submitCount += 1;
      },
      onstop: () => {
        stopCount += 1;
      },
    };
    const rendered = render(ChatInput, props);
    const sendTrigger = rendered.container.querySelector<HTMLButtonElement>('.chat-input-send')!;
    expect(sendTrigger.type).toBe('submit');
    expect(sendTrigger.hasAttribute('data-stop')).toBe(false);

    await rendered.rerender({ ...props, sending: true });
    await tick();
    const stopTrigger = rendered.container.querySelector<HTMLButtonElement>('.chat-input-send')!;
    expect(stopTrigger).toBe(sendTrigger);
    expect(stopTrigger.type).toBe('button');
    expect(stopTrigger.hasAttribute('data-stop')).toBe(true);

    await fireEvent.click(stopTrigger);
    expect(stopCount).toBe(1);
    expect(submitCount).toBe(0);

    await rendered.rerender({ ...props, sending: false });
    await tick();
    const restoredSendTrigger =
      rendered.container.querySelector<HTMLButtonElement>('.chat-input-send')!;
    expect(restoredSendTrigger).toBe(sendTrigger);
    expect(restoredSendTrigger.type).toBe('submit');
    expect(restoredSendTrigger.hasAttribute('data-stop')).toBe(false);
  });

  test('allowFollowUp keeps the composer live: Stop takes Send place until a follow-up is typed, then both show', async () => {
    let submitCount = 0;
    let stopCount = 0;
    const { container } = render(ChatInput, {
      id: 'follow-up-composer',
      sending: true,
      allowFollowUp: true,
      onsubmit: () => {
        submitCount += 1;
      },
      onstop: () => {
        stopCount += 1;
      },
    });
    const composer = await composerEditor(container);
    const stop = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop generating"]',
    )!;

    // With nothing typed, Stop replaces Send: one button, labelled Stop.
    expect(composer.getAttribute('contenteditable')).toBe('true');
    expect(stop.type).toBe('button');
    expect(stop.hasAttribute('data-stop')).toBe(true);
    expect(stop.textContent).not.toContain('Stop');
    expect(container.querySelector('button[aria-label="Send message"]')).toBeNull();
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Attach file"]')?.disabled,
    ).toBe(false);

    await typeInto(composer, 'follow up');
    // A typed message brings Send back beside Stop, so it can be sent without a keyboard.
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')!;
    expect(send.type).toBe('submit');
    expect(send.hasAttribute('data-stop')).toBe(false);
    await pressKey(composer, 'Enter');
    expect(submitCount).toBe(1);

    await typeInto(composer, 'again');
    await fireEvent.click(
      container.querySelector<HTMLButtonElement>('button[aria-label="Stop generating"]')!,
    );
    expect(stopCount).toBe(1);
    expect(submitCount).toBe(1);
  });

  test.each([
    ['enter', 'Press Enter to send a follow-up.'],
    ['modifier-enter', 'Press Command+Enter or Control+Enter to send a follow-up.'],
    ['enter-if-single-line', 'Press Enter to send a single-line follow-up.'],
  ] as const)('the follow-up instruction follows submitOn %s', async (submitOn, expected) => {
    const { container } = render(ChatInput, {
      id: `follow-up-instruction-${submitOn}`,
      sending: true,
      allowFollowUp: true,
      submitOn,
      onstop: () => undefined,
    });

    const composer = await composerEditor(container);
    const description = container.querySelector(`#${composer.getAttribute('aria-describedby')}`);
    const text = description?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(text).toContain(expected);
    if (submitOn === 'modifier-enter') expect(text).not.toContain('Press Enter to send');
  });

  test('moves focus off the side Stop button when it unmounts', async () => {
    const props = {
      id: 'stop-focus',
      sending: true,
      allowFollowUp: true,
      value: 'ready',
      onstop: () => undefined,
    };
    const rendered = render(ChatInput, props);
    const stop = rendered.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop generating"]',
    )!;
    stop.focus();
    expect(document.activeElement).toBe(stop);

    await rendered.rerender({ ...props, sending: false });
    await tick();

    expect(rendered.container.querySelector('button[aria-label="Stop generating"]')).toBeNull();
    expect(document.activeElement).toBe(
      rendered.container.querySelector('button[aria-label="Send message"]'),
    );
  });

  test.each([
    { box: 'a draft', value: 'ready' },
    // Send is off until the update that makes it Stop.
    { box: 'nothing', value: '' },
  ])('keeps focus on Stop while the run is stopping, with $box typed (COR-3265)', async (row) => {
    const props = {
      id: 'stopping-focus',
      sending: true,
      allowFollowUp: true,
      liveFollowUps: true,
      value: row.value,
      onstop: () => undefined,
    };
    const rendered = render(ChatInput, props);
    const stop = () =>
      rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Stop generating"]')!;
    const side = stop();
    side.focus();

    await rendered.rerender({ ...props, allowFollowUp: false, disabled: true });
    await tick();

    expect(stop()).not.toBe(side);
    expect(document.activeElement).toBe(stop());
  });

  const presses = [
    { by: 'the keyboard', down: { key: 'Enter' }, lands: 'the text box' },
    { by: 'a mouse', down: { pointerType: 'mouse' }, lands: 'the text box' },
    { by: 'a finger', down: { pointerType: 'touch' }, lands: 'the composer' },
    { by: 'a pen', down: { pointerType: 'pen' }, lands: 'the composer' },
    { by: 'something unknown', down: undefined, lands: 'the composer' },
  ];
  test.each(
    presses.flatMap((press) => ['', 'ready'].map((value) => Object.assign({ value }, press))),
  )(
    'Stop pressed by $by with "$value" typed leads the focus to $lands (COR-3265)',
    async ({ down, value, lands }) => {
      const props = {
        id: 'stop-pressed',
        sending: true,
        allowFollowUp: true,
        liveFollowUps: true,
        value,
        onstop: () => undefined,
      };
      const rendered = render(ChatInput, props);
      const editor = await composerEditor(rendered.container);
      const stop = rendered.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Stop generating"]',
      )!;
      const form = rendered.container.querySelector('form')!;
      const places = new Map<Element | null, string>([
        [editor, 'the text box'],
        [form, 'the composer'],
      ]);
      stop.focus();
      if (down !== undefined) {
        if ('key' in down) await fireEvent.keyDown(stop, down);
        else await fireEvent.pointerDown(stop, down);
      }
      // The host turns the composer off in the press itself, so this Stop goes away under the focus.
      let turnedOff: Promise<void> | undefined;
      await rendered.rerender({
        onstop: () => {
          turnedOff = rendered.rerender({ allowFollowUp: false, disabled: true });
        },
      });
      await fireEvent.click(stop);
      await turnedOff;
      await quietFor(20);
      expect(stop.isConnected).toBe(false);
      // At once, before the run has ended, and the box takes what is typed there.
      expect(places.get(document.activeElement)).toBe(lands);
      expect(editor.getAttribute('contenteditable')).toBe('true');
      expect(form.querySelector<HTMLButtonElement>('[data-chat-send]')!.type).toBe('button');

      await rendered.rerender({ ...props, sending: false, disabled: false });
      await tick();
      expect(places.get(document.activeElement)).toBe(lands);
      if (lands === 'the composer') expect(form.hasAttribute('data-formatting-open')).toBe(false);

      // The bar that may take the composer's place then takes the focus from any of them.
      await rendered.rerender({
        ...props,
        sending: false,
        status: { kind: 'blocked', reason: 'It can’t run.' },
      });
      await tick();
      expect(document.activeElement).toBe(
        rendered.container.querySelector('.chat-input-blocked-reason'),
      );
    },
  );

  test('falls back to the editor when Send is disabled as the Stop button unmounts', async () => {
    const props = {
      id: 'stop-focus-empty',
      sending: true,
      allowFollowUp: true,
      onstop: () => undefined,
    };
    const rendered = render(ChatInput, props);
    const composer = await composerEditor(rendered.container);
    rendered.container
      .querySelector<HTMLButtonElement>('button[aria-label="Stop generating"]')!
      .focus();

    await rendered.rerender({ ...props, sending: false });
    await tick();

    expect(document.activeElement).toBe(composer);
  });

  test('without allowFollowUp a sending composer cannot submit', async () => {
    let submitCount = 0;
    const { container } = render(ChatInput, {
      id: 'no-follow-up-composer',
      sending: true,
      onsubmit: () => {
        submitCount += 1;
      },
    });
    const composer = await composerEditor(container);

    await typeInto(composer, 'too early');
    await pressKey(composer, 'Enter');

    expect(submitCount).toBe(0);
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Attach file"]')?.disabled,
    ).toBe(true);
  });

  test('hides the programmatic file picker from the accessibility tree', () => {
    const { container } = render(ChatInput, { id: 'attachment-a11y' });
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(picker?.getAttribute('aria-hidden')).toBe('true');
    expect(picker?.tabIndex).toBe(-1);
    expect(container.querySelector('button[aria-label="Attach file"]')).not.toBeNull();
  });

  test('promotes a large plain-text paste to an attachment and restores it when removed', async () => {
    const { container } = render(ChatInput, {
      id: 'large-paste-composer',
      largePasteThreshold: 5,
    });
    const composer = await composerEditor(container);

    await pasteInto(composer, { text: 'sixteen characters' });

    expect(container.querySelector('[aria-label="Attached files"]')).not.toBeNull();
    expect(composer.textContent).toBe('');
    await fireEvent.click(container.querySelector('button[aria-label="Remove pasted-text.txt"]')!);
    await tick();
    expect(composer.textContent).toBe('sixteen characters');
  });

  test('notifies composer listeners after promoting a large paste', async () => {
    const values: string[] = [];
    const { container } = render(ChatInput, {
      id: 'large-paste-callback-composer',
      value: 'keep SELECT',
      largePasteThreshold: 5,
      onComposerInput: (nextValue: string) => values.push(nextValue),
    });
    const composer = await composerEditor(container);
    await selectText(composer, 'SELECT');

    await pasteInto(composer, { text: 'promoted content' });

    expect(composer.textContent).toBe('keep ');
    expect(values.at(-1)?.trimEnd()).toBe('keep');
  });

  test('pastes the text into the editor when attachment validation rejects it', async () => {
    const { container } = render(ChatInput, {
      id: 'rejected-large-paste-composer',
      largePasteThreshold: 5,
      acceptedTypes: ['image/png'],
    });
    const composer = await composerEditor(container);

    await pasteInto(composer, { text: 'sixteen characters' });

    expect(container.querySelector('[aria-label="Attached files"]')).toBeNull();
    expect(composer.textContent).toBe('sixteen characters');
  });

  test('submits a ready promoted paste without requiring unrelated composer text', async () => {
    const submitted: MessageInput[] = [];
    const submittedAttachments: unknown[][] = [];
    const { container } = render(ChatInput, {
      id: 'submitted-large-paste-composer',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput, attachments: unknown[]) => {
        submitted.push(message);
        submittedAttachments.push(attachments);
      },
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);

    await pasteInto(composer, { text: 'sixteen characters' });
    await fireEvent.submit(form);

    expect(submitted).toEqual([{ content: 'sixteen characters', role: 'user' }]);
    expect(submittedAttachments).toEqual([[]]);
  });

  test('rejects a whitespace-only promoted paste', async () => {
    const submitted: MessageInput[] = [];
    const { container } = render(ChatInput, {
      id: 'whitespace-large-paste-composer',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submitted.push(message),
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);

    await pasteInto(composer, { text: '          ' });
    await fireEvent.submit(form);

    expect(submitted).toEqual([]);
  });

  test('reconstructs composer text with every promoted paste and excludes their attachments', async () => {
    const submissions: Array<{ message: MessageInput; attachments: unknown[] }> = [];
    const { container } = render(ChatInput, {
      id: 'multiple-promoted-pastes',
      value: 'summarize:',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput, attachments: unknown[]) =>
        submissions.push({ message, attachments }),
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);
    await selectText(composer, 'summarize:', 'end');
    await pasteInto(composer, { text: ' first document' });
    await pasteInto(composer, { text: ' second document' });
    await fireEvent.submit(form);

    expect(submissions).toEqual([
      {
        message: { role: 'user', content: 'summarize: first document second document' },
        attachments: [],
      },
    ]);
  });

  test('restores a promoted paste at its original selection', async () => {
    const { container } = render(ChatInput, {
      id: 'selected-large-paste-composer',
      value: 'before SELECT after',
      largePasteThreshold: 5,
    });
    const composer = await composerEditor(container);
    await selectText(composer, 'SELECT');

    await pasteInto(composer, { text: 'replacement text' });
    await fireEvent.click(container.querySelector('button[aria-label="Remove pasted-text.txt"]')!);
    await tick();

    expect(composer.textContent).toBe('before replacement text after');
  });

  test('preserves instructions typed after promoting a paste over a selection', async () => {
    const submissions: MessageInput[] = [];
    const { container } = render(ChatInput, {
      id: 'selected-paste-follow-up-composer',
      value: 'before SELECT after',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);
    await selectText(composer, 'SELECT');

    await pasteInto(composer, { text: 'replacement text' });
    await typeInto(composer, 'summarize ');
    await fireEvent.submit(form);

    expect(submissions).toEqual([
      { role: 'user', content: 'before replacement textsummarize  after' },
    ]);
  });

  test('keeps a promoted paste in place through an edit before it', async () => {
    const submissions: MessageInput[] = [];
    const { container } = render(ChatInput, {
      id: 'repeated-character-paste-composer',
      value: 'aaaa',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);
    await selectText(composer, 'aa', 'end');
    await pasteInto(composer, { text: 'PASTE' });

    await selectText(composer, 'aa', 'start');
    await typeInto(composer, 'b');
    await fireEvent.submit(form);

    expect(submissions).toEqual([{ role: 'user', content: 'baaPASTEaa' }]);
  });

  test('tracks the promoted paste restoration place through composer edits', async () => {
    const { container } = render(ChatInput, {
      id: 'edited-large-paste-composer',
      value: 'before SELECT after',
      largePasteThreshold: 5,
    });
    const composer = await composerEditor(container);
    await selectText(composer, 'SELECT');
    await pasteInto(composer, { text: 'replacement text' });

    await selectText(composer, 'before', 'start');
    await typeInto(composer, 'prefix ');
    await fireEvent.click(container.querySelector('button[aria-label="Remove pasted-text.txt"]')!);
    await tick();

    expect(composer.textContent).toBe('prefix before replacement text after');
  });

  test('keeps the places of the other promoted pastes when an earlier paste is restored', async () => {
    const submissions: MessageInput[] = [];
    const { container } = render(ChatInput, {
      id: 'translated-promoted-pastes',
      value: 'ab',
      largePasteThreshold: 1,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    const form = container.querySelector('form')!;
    const composer = await composerEditor(container);

    await selectText(composer, 'ab', 'start');
    await pasteInto(composer, { text: 'A' });
    await selectText(composer, 'ab', 'end');
    await pasteInto(composer, { text: 'B' });

    const removeButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Remove pasted-text.txt"]',
    );
    await fireEvent.click(removeButtons[0]!);
    await tick();
    await fireEvent.submit(form);

    expect(submissions).toEqual([{ role: 'user', content: 'AabB' }]);
  });

  test('clears promoted-paste state after an enhanced form-action submission', async () => {
    const submissions: MessageInput[] = [];
    const { container } = render(ChatInput, {
      id: 'form-action-promoted-paste',
      action: '/messages',
      value: 'summarize: ',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    const form = container.querySelector('form')!;
    form.addEventListener('submit', (event) => event.preventDefault());
    const composer = await composerEditor(container);
    await selectText(composer, 'summarize:', 'end');
    await pasteInto(composer, { text: ' source document' });

    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await tick();
    expect(composer.textContent).toBe('summarize: source document');
    expect(container.querySelector<HTMLInputElement>('input[type="hidden"]')?.value).toBe(
      'summarize: source document',
    );

    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await tick();
    expect(submissions).toEqual([
      { role: 'user', content: 'summarize: source document' },
      { role: 'user', content: 'summarize: source document' },
    ]);
  });

  test('puts a promoted paste at the end when the bound value is replaced externally', async () => {
    const submissions: MessageInput[] = [];
    const rendered = render(ChatInput, {
      id: 'external-value-promoted-paste',
      value: 'summarize:',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    const form = rendered.container.querySelector('form')!;
    const composer = await composerEditor(rendered.container);
    await selectText(composer, 'summarize', 'start');
    await pasteInto(composer, { text: ' source document' });

    await rendered.rerender({
      id: 'external-value-promoted-paste',
      value: 'Please summarize:',
      largePasteThreshold: 5,
      onsubmit: (message: MessageInput) => submissions.push(message),
    });
    await tick();
    await fireEvent.submit(form);

    expect(submissions).toEqual([{ role: 'user', content: 'Please summarize: source document' }]);
  });

  test('shows an instructional copy-drop overlay with copy semantics', async () => {
    const { container } = render(ChatInput, { id: 'drop-overlay-composer' });
    const form = container.querySelector('form')!;
    const dataTransfer = { dropEffect: 'none', types: ['Files'], files: [] };
    const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(dragOver, 'dataTransfer', { value: dataTransfer });

    await fireEvent.dragEnter(form, { dataTransfer });
    form.dispatchEvent(dragOver);
    expect(dataTransfer.dropEffect).toBe('copy');
    expect(container.querySelector('.chat-input-drop-overlay')?.textContent).toContain(
      'Drop files to attach',
    );
  });

  test('does not show the file overlay for non-file drags', async () => {
    const { container } = render(ChatInput, { id: 'non-file-drop-overlay-composer' });
    const form = container.querySelector('form')!;
    const dataTransfer = { dropEffect: 'none', types: ['text/plain'], files: [] };
    const dragEnter = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(dragEnter, 'dataTransfer', { value: dataTransfer });
    const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(dragOver, 'dataTransfer', { value: dataTransfer });

    form.dispatchEvent(dragEnter);
    form.dispatchEvent(dragOver);

    expect(dragEnter.defaultPrevented).toBe(false);
    expect(dragOver.defaultPrevented).toBe(false);
    expect(dataTransfer.dropEffect).toBe('none');
    expect(container.querySelector('.chat-input-drop-overlay')).toBeNull();
  });

  describe('getValue()', () => {
    test('returns the current composer text after the user types', async () => {
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, { target, props: { id: 'get-value-composer' } });
      const api = instance as unknown as { getValue: () => string };

      const composer = await composerEditor(target);
      await typeInto(composer, 'draft message');

      expect(api.getValue()).toBe('draft message');

      unmount(instance);
      target.remove();
    });

    test('reflects an empty string after clear()', async () => {
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, { target, props: { id: 'get-value-after-clear' } });
      const api = instance as unknown as { getValue: () => string; clear: () => void };

      const composer = await composerEditor(target);
      await typeInto(composer, 'to be cleared');
      expect(api.getValue()).toBe('to be cleared');

      api.clear();
      expect(api.getValue()).toBe('');
      await tick();
      expect(composer.textContent).toBe('');

      unmount(instance);
      target.remove();
    });
  });

  describe('setValue() and submit()', () => {
    test('setValue shows the Markdown formatted and notifies composer observers without an event', async () => {
      const changes: Array<{ value: string; event: Event | undefined }> = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'set-value-composer',
          onComposerInput: (value: string, event?: Event) => changes.push({ value, event }),
        },
      });
      const api = instance as unknown as {
        getValue: () => string;
        setValue: (markdown: string) => void;
      };
      const composer = await composerEditor(target);

      api.setValue('Run **/help** now');

      expect(api.getValue()).toBe('Run **/help** now');
      expect(composer.querySelector('strong')?.textContent).toBe('/help');
      expect(changes.at(-1)).toEqual({ value: 'Run **/help** now', event: undefined });

      unmount(instance);
      target.remove();
    });

    test('submit sends what the composer holds, and does nothing when it cannot send', async () => {
      const sent: MessageInput[] = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: { id: 'submit-composer', onsubmit: (message: MessageInput) => sent.push(message) },
      });
      const api = instance as unknown as {
        setValue: (markdown: string) => void;
        submit: () => void;
      };
      await composerEditor(target);

      api.submit();
      expect(sent).toEqual([]);

      api.setValue('ship it');
      api.submit();
      expect(sent).toEqual([{ role: 'user', content: 'ship it' }]);

      unmount(instance);
      target.remove();
    });
  });

  describe('onComposerInput', () => {
    test('fires with the current composer value on every change', async () => {
      const values: string[] = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'onComposerInput-composer',
          onComposerInput: (value: string) => values.push(value),
        },
      });

      const composer = await composerEditor(target);
      await typeInto(composer, '/help');

      expect(values).toEqual(['/', '/h', '/he', '/hel', '/help']);

      unmount(instance);
      target.remove();
    });

    test('reports the empty value after a standalone submission clears the composer', async () => {
      const values: string[] = [];
      const { container } = render(ChatInput, {
        id: 'onComposerInput-cleared-after-send',
        onsubmit: () => undefined,
        onComposerInput: (value: string) => values.push(value),
      });
      const form = container.querySelector('form')!;
      const composer = await composerEditor(container);

      await typeInto(composer, 'sent follow-up');
      await fireEvent.submit(form);
      await tick();

      expect(composer.textContent).toBe('');
      expect(values.at(-2)).toBe('sent follow-up');
      expect(values.at(-1)).toBe('');
    });

    test('does not throw when omitted', async () => {
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: { id: 'onComposerInput-omitted-composer' },
      });

      const composer = await composerEditor(target);
      await typeInto(composer, 'no listener');
      expect(composer.textContent).toBe('no listener');

      unmount(instance);
      target.remove();
    });
  });

  describe('onComposerKeyDown', () => {
    test('supports modifier-enter submission', async () => {
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'modifier-enter-composer',
          submitOn: 'modifier-enter',
          onsubmit: () => (submitCount += 1),
        },
      });
      const composer = await composerEditor(target);
      const shortcutDescription = target.querySelector(
        `#${composer.getAttribute('aria-describedby')}`,
      );
      expect(shortcutDescription?.textContent).toContain('Command+Enter or Control+Enter to send');
      expect(target.querySelector('.chat-input-hint')?.textContent).toBe(
        'Command or Control and Enter to send. Enter for a new line.',
      );
      await typeInto(composer, 'send this');

      await pressKey(composer, 'Enter');
      expect(submitCount).toBe(0);
      await pressKey(composer, 'Enter', commandModifier());
      expect(submitCount).toBe(1);

      unmount(instance);
      target.remove();
    });

    test('submits only single-line content in enter-if-single-line mode', async () => {
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'single-line-enter-composer',
          submitOn: 'enter-if-single-line',
          clearOnSubmit: false,
          onsubmit: () => (submitCount += 1),
        },
      });
      const composer = await composerEditor(target);
      await typeInto(composer, 'first\nsecond');
      expect(target.querySelector('.chat-input-hint')?.textContent).toBe(
        'Enter to send. Shift and Enter for a new line.',
      );
      await pressKey(composer, 'Enter');
      expect(submitCount).toBe(0);
      await replaceTextIn(composer, 'single line');
      await pressKey(composer, 'Enter');
      expect(submitCount).toBe(1);

      unmount(instance);
      target.remove();
    });

    test('fires before Enter-to-send internal handling', async () => {
      const calls: string[] = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-keydown-order',
          onComposerKeyDown: () => calls.push('keydown'),
          onsubmit: () => calls.push('submit'),
        },
      });

      const composer = await composerEditor(target);
      await typeInto(composer, 'send this');
      calls.length = 0;
      await pressKey(composer, 'Enter');

      expect(calls).toEqual(['keydown', 'submit']);

      unmount(instance);
      target.remove();
    });

    test('skips Enter-to-send when the consumer prevents default', async () => {
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-keydown-prevent-default',
          onComposerKeyDown: (event: KeyboardEvent) => event.preventDefault(),
          onsubmit: () => {
            submitCount += 1;
          },
        },
      });

      const composer = await composerEditor(target);
      // The hook takes every key, so the text is put in place rather than typed.
      (instance as unknown as { setValue: (markdown: string) => void }).setValue('overlay choice');
      await pressKey(composer, 'Enter');

      expect(submitCount).toBe(0);

      unmount(instance);
      target.remove();
    });

    test('keeps Enter-to-send working when the hook is omitted', async () => {
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-keydown-omitted',
          onsubmit: () => {
            submitCount += 1;
          },
        },
      });

      const composer = await composerEditor(target);
      await typeInto(composer, 'plain send');
      await pressKey(composer, 'Enter');

      expect(submitCount).toBe(1);

      unmount(instance);
      target.remove();
    });

    test('does not submit Enter while IME composition is active', async () => {
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-keydown-ime',
          onsubmit: () => {
            submitCount += 1;
          },
        },
      });

      const composer = await composerEditor(target);
      await typeInto(composer, 'かな');
      await fireEvent.compositionStart(composer);
      composer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      );
      await tick();

      expect(submitCount).toBe(0);

      unmount(instance);
      target.remove();
    });

    test('does not call the consumer hook during IME composition', async () => {
      let keydownCount = 0;
      let submitCount = 0;
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-keydown-ime-hook',
          onComposerKeyDown: (event: KeyboardEvent) => {
            keydownCount += 1;
            event.preventDefault();
          },
          onsubmit: () => {
            submitCount += 1;
          },
        },
      });

      const composer = await composerEditor(target);
      (instance as unknown as { setValue: (markdown: string) => void }).setValue('かな');
      await fireEvent.compositionStart(composer);
      composer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      );
      await tick();

      expect(keydownCount).toBe(0);
      expect(submitCount).toBe(0);

      unmount(instance);
      target.remove();
    });
  });

  describe('composer overlay caret hooks', () => {
    test('fires onComposerSelectionChange for pointer and caret-key activity', async () => {
      const events: string[] = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-selection-change',
          onComposerSelectionChange: (event: Event) => events.push(event.type),
        },
      });

      const composer = await composerEditor(target);
      await fireEvent.pointerUp(composer);
      await fireEvent.keyUp(composer, { key: 'ArrowLeft' });

      expect(events).toEqual(['pointerup', 'keyup']);

      unmount(instance);
      target.remove();
    });

    test('fires onComposerBlur when focus leaves the composer', async () => {
      const events: string[] = [];
      const target = document.createElement('div');
      document.body.append(target);
      const instance = mount(ChatInput, {
        target,
        props: {
          id: 'composer-blur',
          onComposerBlur: (event: FocusEvent) => events.push(event.type),
        },
      });

      const composer = await composerEditor(target);
      await fireEvent.blur(composer);

      expect(events).toEqual(['blur']);

      unmount(instance);
      target.remove();
    });
  });

  describe('composer ARIA pass-through', () => {
    test('renders overlay ARIA attributes on the composer editor', async () => {
      const { container } = render(ChatInput, {
        id: 'composer-aria',
        composerRole: 'combobox',
        composerAriaExpanded: 'true',
        composerAriaControls: 'slash-command-listbox',
        composerAriaActiveDescendant: 'slash-command-option-2',
        composerAriaAutocomplete: 'list',
      });

      const composer = await composerEditor(container);

      expect(composer?.getAttribute('role')).toBe('combobox');
      expect(composer?.getAttribute('aria-expanded')).toBe('true');
      expect(composer?.getAttribute('aria-controls')).toBe('slash-command-listbox');
      expect(composer?.getAttribute('aria-activedescendant')).toBe('slash-command-option-2');
      expect(composer?.getAttribute('aria-autocomplete')).toBe('list');
    });

    test('updates overlay ARIA attributes reactively', async () => {
      const view = render(ChatInput, {
        id: 'composer-aria-reactive',
        composerRole: 'combobox',
        composerAriaExpanded: 'false',
        composerAriaControls: 'slash-command-listbox',
        composerAriaActiveDescendant: undefined,
        composerAriaAutocomplete: 'list',
      });
      const composer = await composerEditor(view.container);

      await view.rerender({
        id: 'composer-aria-reactive',
        composerRole: 'combobox',
        composerAriaExpanded: 'true',
        composerAriaControls: 'slash-command-listbox',
        composerAriaActiveDescendant: 'slash-command-option-1',
        composerAriaAutocomplete: 'both',
      });

      expect(composer?.getAttribute('aria-expanded')).toBe('true');
      expect(composer?.getAttribute('aria-activedescendant')).toBe('slash-command-option-1');
      expect(composer?.getAttribute('aria-autocomplete')).toBe('both');
    });
  });
});

test('submits a ready ordinary attachment with an empty message', async () => {
  const submissions: Array<{ message: MessageInput; attachments: unknown[] }> = [];
  const target = document.createElement('div');
  document.body.append(target);
  const instance = mount(ChatInput, {
    target,
    props: {
      id: 'ordinary-attachment-only-composer',
      onsubmit: (message: MessageInput, attachments: unknown[]) =>
        submissions.push({ message, attachments }),
    },
  });

  instance.addFiles([new File(['image'], 'image.png', { type: 'image/png' })]);
  await tick();
  await fireEvent.submit(target.querySelector('form')!);

  expect(submissions).toHaveLength(1);
  expect(submissions[0]?.message).toEqual({ role: 'user', content: '' });
  expect(submissions[0]?.attachments).toHaveLength(1);
  unmount(instance);
  target.remove();
});

test('keeps an uploading code attachment from submitting', async () => {
  let submitCount = 0;
  const target = document.createElement('div');
  document.body.append(target);
  const instance = mount(ChatInput, {
    target,
    props: { id: 'pending-attachment-composer', onsubmit: () => (submitCount += 1) },
  });

  const file = new File(['const value = 1;'], 'pending.ts', { type: 'text/typescript' });
  Object.defineProperty(file, 'text', { value: () => new Promise<string>(() => {}) });
  instance.addFiles([file]);
  await tick();

  const send = target.querySelector<HTMLButtonElement>('.chat-input-send');
  expect(send?.disabled).toBe(true);
  await fireEvent.submit(target.querySelector('form')!);
  expect(submitCount).toBe(0);
  unmount(instance);
  target.remove();
});

describe('ChatInput composer controls (COR-1552)', () => {
  test('the send button renders the send-horizontal glyph, not the arrow-up glyph', () => {
    const { container } = render(ChatInput, { id: 'send-glyph' });

    const send = container.querySelector<HTMLButtonElement>('button.chat-input-send');
    expect(send?.getAttribute('aria-label')).toBe('Send message');
    expect(send?.querySelector('svg.lucide-send-horizontal')).not.toBeNull();
    expect(send?.querySelector('svg.lucide-arrow-up')).toBeNull();
  });

  test('an empty composer disables the send button', () => {
    const { container } = render(ChatInput, { id: 'send-disabled' });

    expect(container.querySelector<HTMLButtonElement>('button.chat-input-send')?.disabled).toBe(
      true,
    );
  });

  test('the stop state keeps its own glyph in place of the send glyph', () => {
    const { container } = render(ChatInput, {
      id: 'stop-glyph',
      sending: true,
      onstop: () => {},
    });

    const stop = container.querySelector<HTMLButtonElement>('button.chat-input-send[data-stop]');
    expect(stop?.getAttribute('aria-label')).toBe('Stop generating');
    expect(stop?.querySelector('svg.lucide-send-horizontal')).toBeNull();
  });

  test('no keyboard shortcut text is visible', () => {
    const { container } = render(ChatInput, { id: 'hint-hidden' });

    const shortcutText = Array.from(container.querySelectorAll<HTMLElement>('*')).filter(
      (element) =>
        element.children.length === 0 &&
        /Press .*(to send|for a newline)/.test(element.textContent),
    );
    expect(shortcutText.length).toBeGreaterThan(0);
    for (const element of shortcutText) {
      expect(
        element.closest('.cinder-sr-only'),
        `"${element.textContent.trim()}" renders visibly`,
      ).not.toBeNull();
    }
  });
});
