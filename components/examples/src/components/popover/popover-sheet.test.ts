/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import {
  DEFAULT_TEST_VIEWPORT,
  setTestViewportWidth,
} from '@lostgradient/component-tooling/test/viewport.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/svelte');
const { default: Popover } =
  await import('@lostgradient/popover/components/popover/popover.svelte');
const { default: Combobox } =
  await import('@lostgradient/combobox/components/combobox/combobox.svelte');
const { default: MultiSelect } =
  await import('@lostgradient/multi-select/components/multi-select/multi-select.svelte');
const { default: Dropdown } =
  await import('@lostgradient/dropdown/components/dropdown/dropdown.svelte');
const { default: DropdownCompoundFixture } =
  await import('@lostgradient/dropdown/test/fixtures/dropdown-compound-fixture.svelte');
const { resetEscapeStack } = await import('@lostgradient/foundation/_internal/overlay.ts');

beforeEach(() => {
  document.body.replaceChildren();
  resetEscapeStack();
});

afterEach(() => {
  cleanup();
  setTestViewportWidth(DEFAULT_TEST_VIEWPORT.width);
});

const triggerSnippet = createRawSnippet(() => ({
  render: () => `<button type="button">Open</button>`,
  setup: () => {},
}));

const contentSnippet = createRawSnippet(() => ({
  render: () => `<span>Quick settings</span>`,
  setup: () => {},
}));

function openPopover(props: Record<string, unknown> = {}) {
  return render(Popover, {
    props: {
      open: true,
      label: 'Quick settings',
      trigger: triggerSnippet,
      children: contentSnippet,
      ...props,
    },
  });
}

describe('Popover sheetBelow', () => {
  test('below 640px a focus-taking popover opens in the bottom Drawer', async () => {
    setTestViewportWidth(375);
    openPopover({ id: 'settings' });

    let drawer: HTMLDialogElement | null = null;
    await waitFor(() => {
      drawer = document.body.querySelector<HTMLDialogElement>('dialog.cinder-drawer');
      if (!drawer?.querySelector('[data-cinder-placement="bottom"]')) {
        throw new Error('bottom drawer not rendered');
      }
    });
    const content = document.getElementById('settings');
    expect(content?.closest('dialog')).toBe(drawer);
    expect(content?.getAttribute('data-cinder-sheet')).toBe('drawer');
    // The Drawer is the dialog; the content carries no second dialog role.
    expect(content?.hasAttribute('role')).toBe(false);
    expect(drawer!.querySelector('.cinder-drawer__title')?.textContent).toBe('Quick settings');
    expect(document.body.querySelector('.cinder-popover')).toBeNull();
  });

  test('closing the bottom Drawer closes the popover', async () => {
    setTestViewportWidth(375);
    let open = true;
    render(Popover, {
      props: {
        get open() {
          return open;
        },
        set open(value: boolean) {
          open = value;
        },
        label: 'Quick settings',
        trigger: triggerSnippet,
        children: contentSnippet,
      },
    });
    let close: HTMLButtonElement | null = null;
    await waitFor(() => {
      close = document.body.querySelector<HTMLButtonElement>('.cinder-drawer__close');
      if (!close) throw new Error('close button not rendered');
    });
    await fireEvent.click(close!);
    await waitFor(() => {
      if (open) throw new Error('popover still open');
    });
  });

  test('below 640px a popover that keeps focus on its trigger docks its own panel', async () => {
    setTestViewportWidth(375);
    openPopover({ focusManagement: 'preserve', role: 'group' });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    const panel = document.body.querySelector<HTMLElement>('.cinder-popover')!;
    expect(panel.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(panel.getAttribute('style')).toBeNull();
    expect(document.body.querySelector('dialog.cinder-drawer')).toBeNull();
  });

  const field = createRawSnippet(() => ({
    render: () => `<input aria-label="Name" />`,
    setup: () => {},
  }));

  /** The panel in the form asked for, once the viewport has chosen it. */
  async function panelAs(form: 'docked' | 'anchored'): Promise<HTMLElement> {
    await waitFor(() => {
      const drawn = document.body
        .querySelector('.cinder-popover')
        ?.getAttribute('data-cinder-sheet');
      if ((drawn ?? 'anchored') !== form) throw new Error(`the panel is ${drawn ?? 'anchored'}`);
    });
    return document.body.querySelector<HTMLElement>('.cinder-popover')!;
  }

  for (const lazy of [true, false]) {
    test(`an open popover docks when the viewport narrows, and goes back, as one element (lazy: ${lazy})`, async () => {
      setTestViewportWidth(1280);
      const changes: boolean[] = [];
      openPopover({
        lazy,
        children: field,
        onOpenChange: (open: boolean) => changes.push(open),
      });
      const panel = await panelAs('anchored');
      const input = panel.querySelector('input')!;
      await waitFor(() => {
        if (document.activeElement !== input) throw new Error('the field is not focused');
      });
      input.value = 'Ada';

      for (const [width, form] of [
        [320, 'docked'],
        [1280, 'anchored'],
        [320, 'docked'],
      ] as const) {
        setTestViewportWidth(width);
        expect(await panelAs(form)).toBe(panel);
        expect(panel.querySelector('input')).toBe(input);
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe('Ada');
        expect(panel.querySelectorAll('.cinder-popover__sheet-close').length).toBe(
          form === 'docked' ? 1 : 0,
        );
      }
      expect(document.body.querySelector('dialog.cinder-drawer')).toBeNull();
      expect(changes).toEqual([]);
    });
  }

  test('focus on the Close button goes to the panel when the sheet returns to its trigger', async () => {
    setTestViewportWidth(1280);
    openPopover({ focusManagement: 'preserve', role: 'group' });
    await panelAs('anchored');
    setTestViewportWidth(375);
    const panel = await panelAs('docked');
    panel.querySelector<HTMLButtonElement>('.cinder-popover__sheet-close')!.focus();

    setTestViewportWidth(1280);
    await panelAs('anchored');
    expect(document.activeElement).toBe(panel);
  });

  test('a popover that opened in the bottom Drawer stays in it when the viewport grows', async () => {
    setTestViewportWidth(1280);
    const { rerender } = openPopover({ open: false, lazy: true, children: field });
    setTestViewportWidth(375);
    await rerender({ open: true });
    await waitFor(() => {
      if (!document.body.querySelector('dialog.cinder-drawer input')) throw new Error('no drawer');
    });
    const input = document.body.querySelector<HTMLInputElement>('dialog.cinder-drawer input')!;
    input.value = 'Ada';

    setTestViewportWidth(1280);
    await waitFor(() => {
      if (window.innerWidth !== 1280) throw new Error('the viewport has not grown');
    });
    expect(document.body.querySelector('dialog.cinder-drawer input')).toBe(input);
    expect(document.body.querySelector('.cinder-popover')).toBeNull();
  });

  test('sheetBelow={false} keeps an open popover anchored when the viewport narrows', async () => {
    setTestViewportWidth(1280);
    openPopover({ sheetBelow: false });
    const panel = await panelAs('anchored');
    setTestViewportWidth(320);
    expect(await panelAs('anchored')).toBe(panel);
  });

  test('a docked sheet is headed by the label of the control that opened it', async () => {
    setTestViewportWidth(375);
    openPopover({ focusManagement: 'preserve', role: 'group', label: 'Time zone' });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover__sheet-title')) {
        throw new Error('sheet title not rendered');
      }
    });
    const title = document.body.querySelector('.cinder-popover__sheet-title')!;
    expect(title.textContent).toBe('Time zone');
    expect(title.closest('.cinder-popover')?.getAttribute('data-cinder-sheet')).toBe('docked');
    // The panel's accessible name already carries the label, so the visible copy is hidden.
    expect(title.getAttribute('aria-hidden')).toBe('true');
  });

  test('titleVisible false keeps the label as the name but draws no sheet heading', async () => {
    setTestViewportWidth(375);
    openPopover({
      focusManagement: 'preserve',
      role: 'group',
      label: 'Guidance',
      titleVisible: false,
    });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    const panel = document.body.querySelector('.cinder-popover')!;
    expect(panel.getAttribute('aria-label')).toBe('Guidance');
    expect(document.body.querySelector('.cinder-popover__sheet-title')).toBeNull();
  });

  test('the sheet title adds no inline padding past the panel padding', async () => {
    const css = await Bun.file(
      new URL('../../../../popover/src/components/popover/popover.css', import.meta.url),
    ).text();
    const start = css.indexOf('.cinder-popover__sheet-title {');
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).not.toContain('padding-inline');
  });

  test('an anchored popover has no sheet title', async () => {
    setTestViewportWidth(768);
    openPopover({ focusManagement: 'preserve', role: 'group', label: 'Time zone' });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    expect(document.body.querySelector('.cinder-popover__sheet-title')).toBeNull();
  });

  // The docked sheet is non-modal: nothing behind it is inert and a press outside dismisses it. A
  // page-wide shadow in the backdrop colour made it read as modal while the page stayed live, and
  // the handle promised a drag the sheet does not have.
  test('the docked sheet css spans the viewport, lifts its edge, and neither dims the page nor draws a handle', async () => {
    const css = await Bun.file(
      new URL('../../../../popover/src/components/popover/popover.css', import.meta.url),
    ).text();
    const docked = css.slice(css.indexOf(".cinder-popover[data-cinder-sheet='docked'] {"));
    const rule = docked.slice(0, docked.indexOf('}'));
    expect(rule).toContain('max-inline-size: none;');
    expect(rule).toContain('box-shadow: 0 -0.5rem 1.5rem -0.25rem');
    expect(rule).not.toContain('100vmax');
    expect(css).not.toContain(".cinder-popover[data-cinder-sheet='docked']::before");
  });

  test('at tablet width the popover stays anchored', async () => {
    setTestViewportWidth(768);
    openPopover();

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    expect(document.body.querySelector('.cinder-popover')?.hasAttribute('data-cinder-sheet')).toBe(
      false,
    );
    expect(document.body.querySelector('dialog.cinder-drawer')).toBeNull();
  });

  test('sheetBelow={false} keeps the popover anchored on a phone', async () => {
    setTestViewportWidth(375);
    openPopover({ sheetBelow: false });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    expect(document.body.querySelector('dialog.cinder-drawer')).toBeNull();
  });

  test("the bottom Drawer focuses the caller's initialFocus choice", async () => {
    setTestViewportWidth(375);
    const twoButtons = createRawSnippet(() => ({
      render: () =>
        `<div><button type="button">First day</button><button type="button" data-selected>Selected day</button></div>`,
      setup: () => {},
    }));
    openPopover({
      children: twoButtons,
      initialFocus: (panel: HTMLElement) => panel.querySelector<HTMLElement>('[data-selected]'),
    });

    await waitFor(() => {
      if (document.activeElement?.textContent !== 'Selected day') {
        throw new Error(`focus is on ${document.activeElement?.className ?? 'nothing'}`);
      }
    });
  });

  test('onExitComplete waits for the bottom Drawer to finish closing', async () => {
    setTestViewportWidth(375);
    const panelPresentAtExit: boolean[] = [];
    openPopover({
      onExitComplete: () => {
        panelPresentAtExit.push(document.body.querySelector('.cinder-drawer__panel') !== null);
      },
    });
    let close: HTMLButtonElement | null = null;
    await waitFor(() => {
      close = document.body.querySelector<HTMLButtonElement>('.cinder-drawer__close');
      if (!close) throw new Error('close button not rendered');
    });
    expect(panelPresentAtExit).toEqual([]);

    await fireEvent.click(close!);
    await waitFor(() => {
      if (panelPresentAtExit.length === 0) throw new Error('exit not reported');
    });
    expect(panelPresentAtExit).toEqual([false]);
  });

  test('rejects a sheetBelow that is not a CSS length', () => {
    expect(() => openPopover({ sheetBelow: 'small' })).toThrow(
      'Popover sheetBelow must be a CSS length such as "640px", or false.',
    );
  });
});

describe('sheetBelow in the pickers', () => {
  const fruits = [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
  ];

  test('a typed Combobox keeps its listbox anchored under the input at phone width', async () => {
    setTestViewportWidth(375);
    render(Combobox, { id: 'fruit', options: fruits, label: 'Fruit' });
    const input = document.getElementById('fruit') as HTMLInputElement;
    input.focus();
    await fireEvent.focus(input);

    await waitFor(() => {
      if (!document.body.querySelector('[role="listbox"]')) throw new Error('listbox closed');
    });
    const panel = document.body.querySelector<HTMLElement>('.cinder-combobox__panel');
    expect(panel?.hasAttribute('data-cinder-sheet')).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  test('a typed Combobox still docks when sheetBelow asks for it', async () => {
    setTestViewportWidth(375);
    render(Combobox, { id: 'fruit', options: fruits, label: 'Fruit', sheetBelow: '640px' });
    const input = document.getElementById('fruit') as HTMLInputElement;
    input.focus();
    await fireEvent.focus(input);

    await waitFor(() => {
      if (!document.body.querySelector('[role="listbox"]')) throw new Error('listbox closed');
    });
    const panel = document.body.querySelector<HTMLElement>('.cinder-combobox__panel');
    expect(panel?.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(document.activeElement).toBe(input);
  });

  test('a picker Combobox docks its panel at phone width', async () => {
    setTestViewportWidth(375);
    render(Combobox, { id: 'fruit', options: fruits, label: 'Fruit', presentation: 'picker' });
    await fireEvent.click(document.getElementById('fruit')!);

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-combobox__panel')) throw new Error('panel closed');
    });
    expect(
      document.body
        .querySelector<HTMLElement>('.cinder-combobox__panel')
        ?.getAttribute('data-cinder-sheet'),
    ).toBe('docked');
  });

  test('MultiSelect docks its options panel', async () => {
    setTestViewportWidth(375);
    render(MultiSelect, {
      id: 'fruits',
      label: 'Fruits',
      items: [
        { id: 'apple', label: 'Apple' },
        { id: 'banana', label: 'Banana' },
      ],
    });
    await fireEvent.click(document.getElementById('fruits')!);

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-multi-select__panel')) {
        throw new Error('panel closed');
      }
    });
    const panel = document.body.querySelector<HTMLElement>('.cinder-multi-select__panel')!;
    expect(panel.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(panel.getAttribute('style')).toBeNull();
  });

  test('MultiSelect stays anchored at tablet width', async () => {
    setTestViewportWidth(768);
    render(MultiSelect, {
      id: 'fruits',
      label: 'Fruits',
      items: [{ id: 'apple', label: 'Apple' }],
    });
    await fireEvent.click(document.getElementById('fruits')!);

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-multi-select__panel')) {
        throw new Error('panel closed');
      }
    });
    expect(
      document.body.querySelector('.cinder-multi-select__panel')?.hasAttribute('data-cinder-sheet'),
    ).toBe(false);
  });

  test('a compound Dropdown docks its menu and drops the anchored placement', async () => {
    setTestViewportWidth(375);
    render(DropdownCompoundFixture);
    await fireEvent.click(document.body.querySelector<HTMLButtonElement>('.trigger')!);

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-dropdown-menu')) throw new Error('menu closed');
    });
    const menu = document.body.querySelector<HTMLElement>('.cinder-dropdown-menu')!;
    expect(menu.getAttribute('data-cinder-sheet')).toBe('docked');
    expect(menu.hasAttribute('data-cinder-placement')).toBe(false);
    expect(
      document.body.querySelector('.cinder-dropdown')?.hasAttribute('data-cinder-placement'),
    ).toBe(false);
  });

  test('a snippet Dropdown docks its menu', async () => {
    setTestViewportWidth(375);
    render(Dropdown, {
      props: { open: true, trigger: triggerSnippet, children: contentSnippet },
    });

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-dropdown__menu')) throw new Error('menu closed');
    });
    expect(
      document.body.querySelector('.cinder-dropdown__menu')?.getAttribute('data-cinder-sheet'),
    ).toBe('docked');
  });

  test('a Dropdown at desktop width keeps its placement', async () => {
    render(DropdownCompoundFixture);
    await fireEvent.click(document.body.querySelector<HTMLButtonElement>('.trigger')!);

    await waitFor(() => {
      if (!document.body.querySelector('.cinder-dropdown-menu')) throw new Error('menu closed');
    });
    const menu = document.body.querySelector<HTMLElement>('.cinder-dropdown-menu')!;
    expect(menu.hasAttribute('data-cinder-sheet')).toBe(false);
    expect(menu.getAttribute('data-cinder-placement')).not.toBeNull();
  });
});

describe('Popover docked sheet edge', () => {
  test('the docked sheet draws its top edge in the strong tier so it shows in light', async () => {
    const css = await Bun.file(
      new URL('../../../../popover/src/components/popover/popover.css', import.meta.url),
    ).text();
    const docked = css.slice(css.indexOf(".cinder-popover[data-cinder-sheet='docked'] {"));
    expect(docked.slice(0, docked.indexOf('}'))).toContain(
      'border-block-start-color: var(--cinder-border-strong);',
    );
  });
});

describe('Popover docked sheet way out', () => {
  test('a docked sheet draws a Close button that closes the popover; a listbox surface draws none', async () => {
    setTestViewportWidth(375);
    let open = true;
    render(Popover, {
      props: {
        get open() {
          return open;
        },
        set open(value: boolean) {
          open = value;
        },
        label: 'Time zone',
        focusManagement: 'preserve',
        role: 'group',
        trigger: triggerSnippet,
        children: contentSnippet,
      },
    });
    let close: HTMLButtonElement | null = null;
    await waitFor(() => {
      close = document.body.querySelector<HTMLButtonElement>('.cinder-popover__sheet-close');
      if (!close) throw new Error('close button not rendered');
    });
    expect(close!.getAttribute('aria-label')).toBe('Close');
    await fireEvent.click(close!);
    await waitFor(() => {
      if (open) throw new Error('popover still open');
    });
  });

  test('a docked listbox surface holds only options, so it draws no Close button', async () => {
    setTestViewportWidth(375);
    openPopover({ focusManagement: 'preserve', role: 'listbox' });
    await waitFor(() => {
      if (!document.body.querySelector('.cinder-popover')) throw new Error('panel not rendered');
    });
    expect(document.body.querySelector('.cinder-popover__sheet-close')).toBeNull();
  });

  test('the open trigger reads as pressed through a variant-independent overlay', async () => {
    const css = await Bun.file(
      new URL('../../../../popover/src/components/popover/popover.css', import.meta.url),
    ).text();
    expect(css).toMatch(
      /\.cinder-popover__trigger\[data-cinder-portal-owner\]\s*>\s*\[aria-expanded='true'\]\s*\{[^}]*background-image:/s,
    );
  });
});
