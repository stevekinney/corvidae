/// <reference lib="dom" />
/**
 * The composer's states from the Composer board (COR-2284): an empty composer's outlined, muted
 * Send (C1); a ready composer's accent border, ring and filled Send (C2); the run toolbar with its
 * clock, the outlined Stop and the follow-up placeholder (C4); the offline drawer that keeps the
 * draft and names itself on Send (C5); and the draft-restored drawer with Discard draft (C7).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { typeInto } from '@lostgradient/testing/content-editable';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./chat-input.svelte');
const { composerEditor } = await import('./rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function sendOf(container: HTMLElement): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-chat-send]')!;
}

function editorOf(container: HTMLElement): Promise<HTMLElement> {
  return composerEditor(container);
}

/** The placeholder an empty composer shows. */
function placeholderOf(container: HTMLElement): string | undefined {
  return container.querySelector('.chat-input-placeholder')?.textContent?.trim();
}

describe('empty and ready (C1, C2)', () => {
  test('an empty composer leaves Send outlined and off, and the box unmarked', () => {
    const { container } = render(ChatInput, { id: 'state-empty' });
    const send = sendOf(container);

    expect(send.disabled).toBe(true);
    expect(send.classList.contains('button-variant-secondary')).toBe(true);
    expect(container.querySelector('form.chat-input')?.hasAttribute('data-ready')).toBe(false);
  });

  test('a draft marks the box ready and fills Send with the accent', async () => {
    const { container } = render(ChatInput, { id: 'state-ready' });

    await typeInto(await editorOf(container), 'Refund order 4471.');
    await tick();

    expect(container.querySelector('form.chat-input')?.hasAttribute('data-ready')).toBe(true);
    expect(sendOf(container).classList.contains('button-variant-primary')).toBe(true);
    expect(sendOf(container).disabled).toBe(false);
  });

  test('keeps translated Send icon-only while naming it accessibly', async () => {
    const { container } = render(ChatInput, {
      id: 'state-translated-send',
      value: 'A translated draft',
      labels: { send: 'Senden', sendMessage: 'Nachricht senden' },
    });
    const send = sendOf(container);

    expect(send.hasAttribute('data-cinder-icon-only')).toBe(true);
    expect(send.textContent?.trim()).toBe('');
    expect(send.getAttribute('aria-label')).toBe('Nachricht senden');
  });

  test('the elevated box and the quiet empty Send are drawn by the composer styles', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    // The empty composer needs the standard field edge even against a matching surface.
    // The shadow and large radius retain the elevated treatment.
    expect(source).toMatch(
      /\.chat-input\s*\{[^}]*border: var\(--cinder-border-width\) solid var\(--cinder-control-border\);[^}]*border-radius: var\(--_chat-input-radius\);[^}]*box-shadow: var\(--cinder-shadow-md\);/,
    );
    expect(source).toContain('--_chat-input-radius: calc(var(--cinder-radius-lg) * 2);');
    // C2 (COR-2724) replaces that for a ready draft only: the accent border and a ring of one and a
    // half focus-ring widths, both from tokens.
    const ready = /\.chat-input\[data-ready\]\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(ready).toContain('border-color: var(--cinder-accent-solid);');
    expect(ready).toContain('calc(var(--cinder-ring-width) * 1.5)');
    // Unfocused, a ready composer draws no ring: a ring always means focus.
    expect(ready).not.toContain('box-shadow');
    expect(source).toMatch(
      /:global\(\.chat-input-send:disabled\)\s*\{[^}]*background: transparent;/,
    );
    // Offline Send is the same disabled icon button as an empty one: no warning-coloured variant.
    expect(source).not.toContain('data-offline');
    expect(source).toMatch(
      /\.chat-input-editor :global\(\.ProseMirror\),\s*\.chat-input-placeholder\s*\{[^}]*font-size: var\(--cinder-text-base\);/s,
    );
    // The fade over a cut chip is Cinder's edge mask, not an overlay of Chat's own.
    expect(source).not.toContain('attachmentScrollFade');
    expect(source).not.toContain('.chat-input-attachments::after');
    expect(source).toContain('align-items: center;');
  });

  test('the strip wraps, so no chip is ever clipped and none needs a scroll fade', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const strip = /\.chat-input-attachments\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(strip).toContain('flex-flow: row wrap;');
    expect(strip).not.toContain('overflow');
    expect(source).not.toContain('scrollEdgeFade');
  });
});

describe('the run toolbar (C4)', () => {
  test('a working run shows Running and its clock while Stop shows (C4)', () => {
    const { container } = render(ChatInput, {
      id: 'state-running',
      placeholder: 'Message the agent',
      sending: true,
      allowFollowUp: true,
      onstop: () => undefined,
    });

    const running = container.querySelector('[data-chat-running]')!;
    expect(running.classList.contains('chat-input-running')).toBe(true);
    expect(running.classList.contains('cinder-sr-only')).toBe(false);
    expect(running.textContent?.replace(/\s+/gu, ' ').trim()).toBe('Running 0:00');

    const stop = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop generating"]',
    )!;
    expect(stop.textContent?.trim()).toBe('');
    expect(stop.classList.contains('button-variant-secondary')).toBe(true);
    expect(stop.getAttribute('data-cinder-variant')).not.toBe('danger');
    expect(stop.querySelector('svg')).not.toBeNull();

    expect(placeholderOf(container)).toBe('Add another follow-up…');
  });

  test('a running single-row or compact composer draws its clock where the layout draws something (C4, COR-2728)', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const styles = (/<style>([\s\S]*)<\/style>/u.exec(source)?.[1] ?? '').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    );
    // Every selector the authored styles give `display: none`, without Svelte's `:global()` wrappers.
    const hidden = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, , body]) => /(^|[;\s])display:\s*none\s*;/u.test(body ?? ''))
      .flatMap(([, selectors]) => (selectors ?? '').split(','))
      .map((selector) => selector.replace(/:global\(([^)]*)\)/gu, '$1').trim())
      .filter(
        (selector) => selector !== '' && !selector.startsWith('@') && !selector.startsWith('/'),
      );
    // The clock is drawn when it and every ancestor up to the composer escape those selectors.
    const drawn = (element: Element): boolean => {
      for (let node: Element | null = element; node !== null; node = node.parentElement) {
        const current: Element = node;
        const matches = (selector: string): boolean => {
          try {
            return current.matches(selector);
          } catch {
            return false; // a selector the test DOM cannot parse hides nothing here
          }
        };
        if (hidden.some(matches)) return false;
      }
      return true;
    };

    for (const [name, props, shown] of [
      ['single row', { allowAttachments: false }, true],
      ['two row', {}, true],
      ['compact', { compact: true }, false],
    ] as const) {
      const { container, unmount } = render(ChatInput, {
        id: `state-running-${name.replace(' ', '-')}`,
        placeholder: 'Message the agent',
        sending: true,
        allowFollowUp: true,
        onstop: () => undefined,
        ...props,
      });
      const running = container.querySelector('[data-chat-running]')!;
      expect(drawn(running), name).toBe(shown);
      // The matcher sees the rule that is the reason: a single-row composer draws no left group.
      if (name === 'single row') {
        expect(drawn(container.querySelector('.chat-input-footer-left')!)).toBe(false);
      }
      // Where it is drawn it stands in the right group, beside Stop.
      if (shown) expect(running.parentElement?.className).toContain('chat-input-footer-right');
      unmount();
    }
  });

  test('in the narrowest composer the word Running goes from the eye and the clock stays, the word kept for assistive technology (C4, COR-2728)', async () => {
    const { container } = render(ChatInput, {
      id: 'state-running-narrow',
      placeholder: 'Message the agent',
      sending: true,
      allowFollowUp: true,
      onstop: () => undefined,
    });
    const running = container.querySelector('[data-chat-running]')!;
    // The word and the clock are both in the live region's text, whatever the width draws.
    expect(running.textContent?.replace(/\s+/gu, ' ').trim()).toBe('Running 0:00');
    expect(running.getAttribute('aria-live')).toBe('polite');

    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const styles = source.replace(/\/\*[\s\S]*?\*\//gu, '');
    const narrow = /@container \(max-inline-size: 21\.99rem\) \{([\s\S]*?)\n {2}\}\n/u.exec(
      styles,
    )?.[1];
    expect(narrow, 'a container rule for the narrowest composer').toBeDefined();
    // Only the word is taken out of sight (visually hidden, not removed from the tree); the clock
    // is untouched, so m:ss is drawn.
    expect(narrow).toMatch(/\.chat-input-running-label \{[^}]*clip-path: inset\(50%\);/u);
    expect(narrow).not.toContain('display: none');
    expect(narrow).not.toContain('.chat-input-running-time');
  });

  test('a loading send keeps its accessible label while showing only the spinner', () => {
    const { container } = render(ChatInput, {
      id: 'state-starting',
      value: 'Draft',
      starting: 'Loading…',
    });
    const send = sendOf(container);
    expect(send.getAttribute('aria-label')).toBe('Loading…');
    expect(send.hasAttribute('data-cinder-icon-only')).toBe(true);
    expect(send.textContent).not.toContain('Loading…');
    expect(send.querySelector('.chat-input-spinner')).not.toBeNull();
  });

  test('keeps a translated Stop icon-only while naming it accessibly', () => {
    const { container } = render(ChatInput, {
      id: 'state-translated-stop',
      sending: true,
      labels: { stop: 'Anhalten', stopGenerating: 'Generierung anhalten' },
      onstop: () => undefined,
    });
    const stop = sendOf(container);

    expect(stop.hasAttribute('data-cinder-icon-only')).toBe(true);
    expect(stop.textContent?.trim()).toBe('');
    expect(stop.getAttribute('aria-label')).toBe('Generierung anhalten');
  });

  test('an idle composer has no run toolbar and keeps its own placeholder', () => {
    const { container } = render(ChatInput, {
      id: 'state-idle',
      placeholder: 'Message the agent',
      allowFollowUp: true,
    });

    expect(container.querySelector('[data-chat-running]')).toBeNull();
    expect(placeholderOf(container)).toBe('Message the agent');
  });
});

describe('the offline drawer (C5)', () => {
  test('says the draft is kept, keeps it, and turns Send off naming the drawer as the reason', async () => {
    const { container } = render(ChatInput, {
      id: 'state-offline',
      value: 'Draft about order 4471',
      status: { kind: 'offline' },
    });
    await tick();

    const drawer = container.querySelector<HTMLElement>('[data-chat-composer-drawer="offline"]')!;
    expect(drawer.textContent).toContain('Draft saved here. Send comes back when you reconnect.');
    expect(drawer.textContent).not.toMatch(/offline/i);
    // The drawer sits above the box, outside the text column.
    const form = container.querySelector('form.chat-input')!;
    expect(form.contains(drawer)).toBe(false);
    expect(drawer.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It is a drawer, not the line under the box.
    expect(container.querySelector('.chat-input-status')).toBeNull();

    const editor = await editorOf(container);
    expect(editor.textContent).toBe('Draft about order 4471');
    const send = sendOf(container);
    expect(send.disabled).toBe(true);
    expect(send.hasAttribute('data-cinder-icon-only')).toBe(true);
    // Offline never paints the ready halo, even with a draft in the box.
    expect(form.hasAttribute('data-ready')).toBe(false);
    // The notice is the Cinder callout with its tone icon.
    expect(drawer.getAttribute('data-cinder-variant')).toBe('warning');
    expect(drawer.querySelector('.cinder-callout__icon')).not.toBeNull();
    expect(send.getAttribute('aria-describedby')?.split(' ')).toContain(drawer.id);
  });
});

describe('generic drawer notices', () => {
  test('renders every semantic tone through Cinder Callout', () => {
    for (const tone of ['neutral', 'info', 'warning', 'danger'] as const) {
      const { container } = render(ChatInput, {
        id: `state-notice-${tone}`,
        status: { kind: 'drawer-notice', text: `${tone} notice`, tone },
      });
      const drawer = container.querySelector('[data-chat-composer-drawer="drawer-notice"]')!;
      expect(drawer.getAttribute('data-cinder-variant')).toBe(tone);
      expect(drawer.textContent).toContain(`${tone} notice`);
      cleanup();
    }
  });

  test('a blocking reason is visible and described, while a nonblocking notice leaves Send enabled', async () => {
    const nonblocking = render(ChatInput, {
      id: 'state-notice-enabled',
      status: { kind: 'drawer-notice', text: 'History is ready.', tone: 'info' },
    });
    await typeInto(await editorOf(nonblocking.container), 'Keep this draft.');
    await tick();
    expect(sendOf(nonblocking.container).disabled).toBe(false);

    const blocking = render(ChatInput, {
      id: 'state-notice-blocked',
      status: {
        kind: 'drawer-notice',
        text: 'Conversation unavailable.',
        tone: 'warning',
        sendDisabledReason: 'Retry before sending.',
      },
    });
    await typeInto(await editorOf(blocking.container), 'Keep this draft.');
    await tick();
    expect(blocking.container.querySelector('.chat-input-drawer-reason')?.textContent).toBe(
      'Retry before sending.',
    );
    expect(sendOf(blocking.container).disabled).toBe(true);
    expect(sendOf(blocking.container).getAttribute('aria-describedby')).toContain(
      'state-notice-blocked-drawer',
    );
  });

  test('with only a send-disabled reason, keeps typing open, turns Send off and says why beside it, with no notice (COR-2327 B6)', async () => {
    const { container } = render(ChatInput, {
      id: 'state-send-disabled',
      sendDisabledReason: 'Retry to send messages.',
    });
    const editor = await editorOf(container);
    expect(editor.getAttribute('contenteditable')).toBe('true');
    await typeInto(editor, 'Keep this draft.');
    await tick();
    expect(editor.textContent).toBe('Keep this draft.');

    const send = sendOf(container);
    expect(send.disabled).toBe(true);
    const reason = container.querySelector('.chat-input-paused-reason');
    expect(reason?.textContent).toBe('Retry to send messages.');
    expect(send.getAttribute('aria-describedby')).toContain(reason?.id ?? 'missing-reason');
    expect(container.querySelector('[data-chat-composer-drawer]')).toBeNull();
  });

  test('keeps a notice action in Callout’s dedicated action slot', () => {
    const { container } = render(ChatInput, {
      id: 'state-notice-action',
      status: {
        kind: 'drawer-notice',
        text: 'Conversation unavailable.',
        tone: 'warning',
        action: { label: 'Retry', onclick: () => {} },
      },
    });
    const callout = container.querySelector('[data-chat-composer-drawer="drawer-notice"]')!;
    // Callout's default: the action is inline at the trailing end, wrapping under the text only
    // when the row cannot hold both.
    expect(callout.classList.contains('cinder-callout--inline-action')).toBe(true);
    expect(callout.querySelector('.cinder-callout__action button')?.textContent).toContain('Retry');
    expect(callout.querySelector('.cinder-callout__content .cinder-button')).toBeNull();
  });

  test('clearing a blocking notice enables Send without submitting the draft', async () => {
    let submitted = 0;
    const view = render(ChatInput, {
      id: 'state-notice-clears',
      status: {
        kind: 'drawer-notice',
        text: 'Retry before sending.',
        sendDisabledReason: 'Retry before sending.',
      },
      onsubmit: () => (submitted += 1),
    });
    await typeInto(await editorOf(view.container), 'Keep this draft.');
    await tick();
    await view.rerender({ status: undefined });
    await tick();
    const editor = await editorOf(view.container);
    expect(editor.textContent).toBe('Keep this draft.');
    expect(sendOf(view.container).disabled).toBe(false);
    expect(submitted).toBe(0);
  });
});

describe('the draft-restored drawer (C7)', () => {
  test('says when the draft is from, and Discard draft empties the box and tells the host', async () => {
    let discarded = 0;
    const { container } = render(ChatInput, {
      id: 'state-restored',
      value: 'Half-written reply',
      status: {
        kind: 'draft-restored',
        when: 'yesterday at 4:12 PM',
        ondiscard: () => {
          discarded += 1;
        },
      },
    });
    await tick();

    const drawer = container.querySelector<HTMLElement>(
      '[data-chat-composer-drawer="draft-restored"]',
    )!;
    expect(drawer.textContent).toContain('Restored your unsent draft from yesterday at 4:12 PM.');
    // A restored draft can still be sent.
    expect(sendOf(container).disabled).toBe(false);

    const discard = [...drawer.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Discard draft',
    )!;
    await fireEvent.click(discard);
    await tick();

    const editor = await editorOf(container);
    expect(editor.textContent).toBe('');
    expect(discarded).toBe(1);
  });
});

describe('a phone-width composer never types below 16px (round three)', () => {
  test('a container query raises the editor and its markdown overlay to 1rem on a narrow composer', async () => {
    const source = await Bun.file(new URL('./chat-input.svelte', import.meta.url)).text();
    const block = /@container \(max-width: 30rem\) \{([^@]*?)\n  \}/s.exec(source)?.[1] ?? '';
    expect(block).toContain('.chat-input-editor :global(.ProseMirror)');
    expect(block).toContain('.chat-input-placeholder');
    expect(block).toContain('font-size: max(1rem, var(--cinder-text-base));');
  });
});
