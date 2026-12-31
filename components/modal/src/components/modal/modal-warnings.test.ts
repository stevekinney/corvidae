/// <reference lib="dom" />
import { resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, tick, type Snippet } from 'svelte';
import { emptySnippet, installModalDialogStubs } from './modal-test-helpers.ts';

setupHappyDom();
installModalDialogStubs();
const { cleanup, render } = await import('@testing-library/svelte');
const { default: Modal } = await import('./modal.svelte');
let originalWarn: typeof console.warn;
let warnings: string[];
beforeEach(() => {
  originalWarn = console.warn;
  warnings = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args.join(' '));
  };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetScrollLock();
  console.warn = originalWarn;
});
describe('Modal development warnings', () => {
  test('warns when chrome="default" renders with an empty title', () => {
    render(Modal, {
      props: { open: true, title: '', children: emptySnippet },
    });
    expect(
      warnings.some((w) => w.includes('[cinder/Modal]') && w.includes('chrome="default"')),
    ).toBe(true);
  });
  test('does not warn when chrome="default" has a non-empty title', () => {
    render(Modal, {
      props: { open: true, title: 'Confirm deletion', children: emptySnippet },
    });
    expect(warnings.some((w) => w.includes('chrome="default"'))).toBe(false);
  });
  test('warns when chrome="none" renders with an empty aria-label', () => {
    render(Modal, {
      props: { open: true, chrome: 'none', 'aria-label': '', children: emptySnippet },
    });
    expect(warnings.some((w) => w.includes('[cinder/Modal]') && w.includes('chrome="none"'))).toBe(
      true,
    );
  });
  test('does not warn when chrome="none" has a non-empty aria-label', () => {
    render(Modal, {
      props: {
        open: true,
        chrome: 'none',
        'aria-label': 'Image viewer',
        children: emptySnippet,
      },
    });
    expect(warnings.some((w) => w.includes('chrome="none"'))).toBe(false);
  });
  test('a non-string truthy title (a JS consumer bypassing TypeScript) warns instead of throwing', () => {
    // Regression: the guard used to call `.trim()` after only a truthiness
    // check, so a non-string truthy value would throw inside the $effect —
    // turning a dev-only warning into a hard crash.
    expect(() => {
      const options = {
        props: {
          open: true,
          title: '',
          children: emptySnippet,
        },
      };
      Reflect.set(options.props, 'title', { not: 'a string' });
      render(Modal, options);
    }).not.toThrow();
    expect(
      warnings.some((w) => w.includes('[cinder/Modal]') && w.includes('chrome="default"')),
    ).toBe(true);
  });
  test('a non-string truthy aria-label in the chromeless chrome warns instead of throwing', () => {
    expect(() => {
      const options = {
        props: {
          open: true,
          chrome: 'none' as const,
          'aria-label': '',
          children: emptySnippet,
        },
      };
      Reflect.set(options.props, 'aria-label', { not: 'a string' });
      render(Modal, options);
    }).not.toThrow();
    expect(warnings.some((w) => w.includes('[cinder/Modal]') && w.includes('chrome="none"'))).toBe(
      true,
    );
  });

  describe('a row of buttons at the end of the body', () => {
    const html = (markup: string): Snippet => createRawSnippet(() => ({ render: () => markup }));
    const buttons = '<button type="button">Cancel</button><button type="button">Save</button>';
    const row = html(`<div>${buttons}</div>`);
    const footerWarnings = () => warnings.filter((w) => w.includes('`footer`')).length;

    test('warns when the row is the last thing in the body', async () => {
      render(Modal, { props: { open: true, title: 'Rename', children: row } });
      await tick();
      expect(footerWarnings()).toBe(1);
    });

    test('warns when the row ends a form, past the status region a loading button mounts', async () => {
      const children = html(
        `<form><input /><div>${buttons}<span data-cinder-button-status role="status"></span></div></form>`,
      );
      render(Modal, { props: { open: true, title: 'Rename', children } });
      await tick();
      expect(footerWarnings()).toBe(1);
    });

    test('warns once while it stays open', async () => {
      const view = render(Modal, { props: { open: true, title: 'Rename', children: row } });
      await tick();
      await view.rerender({ title: 'Renamed' });
      expect(footerWarnings()).toBe(1);
    });

    test.each([
      { when: 'a footer holds the actions', props: { children: row, footer: emptySnippet } },
      {
        when: 'the body ends in one button',
        props: { children: html('<div><button type="button">Try again</button></div>') },
      },
      {
        when: 'the buttons are choices in a list',
        props: { children: html(`<ul><li>${buttons}</li></ul>`) },
      },
      {
        when: 'something follows the buttons',
        props: { children: html(`<form><div>${buttons}</div><p>Saved.</p></form>`) },
      },
      { when: 'the modal is closed', props: { children: row, open: false } },
    ])('stays quiet when $when', async ({ props }) => {
      render(Modal, { props: { open: true, title: 'Rename', ...props } });
      await tick();
      expect(footerWarnings()).toBe(0);
    });

    test('stays quiet in a chromeless modal, which owns its whole surface', async () => {
      render(Modal, {
        props: { open: true, chrome: 'none', 'aria-label': 'Image viewer', children: row },
      });
      await tick();
      expect(footerWarnings()).toBe(0);
    });
  });
});
