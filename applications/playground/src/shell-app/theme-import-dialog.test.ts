/// <reference lib="dom" />
import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, unmount } from 'svelte';

import { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { evaluator } from './theme-builder-test-support.ts';
import ThemeImportDialog from './theme-import-dialog.svelte';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
let restoreScroll: (() => void) | null = null;
afterEach(() => {
  restoreScroll?.();
  restoreScroll = null;
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  document.body.replaceChildren();
});

describe('pasting JSON', () => {
  test('keeps the keyboard from rewriting it and brings the result into view', async () => {
    const controller = new ThemeBuilderController({
      workbench: new ThemeWorkbenchState(),
      evaluator,
      persistence: null,
    });
    await controller.start();
    const target = document.createElement('div');
    document.body.append(target);
    mounted = mount(ThemeImportDialog, {
      target,
      props: { controller, open: true, onClose: () => {} },
    });
    flushSync();

    const field = document.querySelector<HTMLTextAreaElement>('#theme-import-paste')!;
    expect(field.getAttribute('autocorrect')).toBe('off');
    expect(field.getAttribute('autocapitalize')).toBe('off');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(field.getAttribute('spellcheck')).toBe('false');

    const scrolled: (string | null)[] = [];
    restoreScroll = stubPrototypeMethod(
      Element.prototype,
      'scrollIntoView',
      function (this: Element) {
        scrolled.push(this.getAttribute('data-testid'));
      },
    );
    field.value = 'not json';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const checkButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Check pasted JSON',
    )!;
    checkButton.focus();
    checkButton.click();
    flushSync();
    // Disabling the button while it works would drop its focus onto the dialog's scroll area.
    expect(checkButton.disabled).toBe(false);
    await waitUntil(() => scrolled.includes('import-result'), { message: 'the result in view' });
    expect(document.querySelector('[data-testid="import-announcer"]')?.textContent).toContain(
      'This can’t be imported',
    );
  });
});
