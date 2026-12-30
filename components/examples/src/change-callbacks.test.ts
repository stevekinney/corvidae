/// <reference lib="dom" />
/**
 * The contract every `on<Prop>Change` callback shares: it is called once, with the new value, when
 * the component changes its own bindable value, and never when the parent changes it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { resetEscapeStack, resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import { setupHappyDom, waitUntil } from '@lostgradient/testing';

setupHappyDom();

// happy-dom has no `showModal`, and its `close` sends no event; the dialogs need both.
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    writable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  },
  close: {
    configurable: true,
    writable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    },
  },
});

const { render, fireEvent, cleanup, screen } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./change-callbacks.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetEscapeStack();
  resetScrollLock();
});

type Values = { flag?: boolean; ids?: string[]; text?: string; page?: number };

type Case = {
  component: string;
  /** The bound value before the person acts. */
  start: Values;
  act: () => unknown;
  /** The one value the callback receives. */
  reported: unknown;
  /** What the parent writes instead. */
  parentWrites: Values;
};

const press = (name: RegExp | string) => () =>
  fireEvent.click(screen.getByRole('button', { name, hidden: true }));
const pick =
  (role: string, name: RegExp | string = 'Banana') =>
  () =>
    fireEvent.click(screen.getByRole(role, { name, hidden: true }));
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
const cancelDialog = () =>
  fireEvent(document.querySelector('dialog')!, new Event('cancel', { cancelable: true }));

const opened = { start: { flag: true }, reported: false, parentWrites: { flag: false } };
const closed = { start: { flag: false }, reported: true, parentWrites: { flag: true } };
const chosen = { start: { ids: ['a'] }, parentWrites: { ids: ['b'] } };

const cases = [
  { component: 'Modal', ...opened, act: press('Close') },
  { component: 'Modal', ...opened, act: cancelDialog },
  { component: 'Drawer', ...opened, act: press('Close drawer') },
  { component: 'Drawer', ...opened, act: cancelDialog },
  { component: 'Drawer (non-modal)', ...opened, act: escape },
  { component: 'Popover', ...opened, act: escape },
  { component: 'Dropdown', ...closed, act: press('Trigger') },
  { component: 'Dropdown', ...opened, act: press('Trigger') },
  { component: 'SpeedDial', ...closed, act: press('Quick actions') },
  { component: 'SpeedDial', ...opened, act: press('Quick actions') },
  { component: 'CommandPalette', ...opened, act: press(/Close/) },
  {
    component: 'CommandMenu',
    ...opened,
    act: () => fireEvent.keyDown(screen.getByLabelText('Command'), { key: 'Escape' }),
  },
  { component: 'AlertDialog', ...opened, act: press('OK') },
  { component: 'ConfirmDialog', ...opened, act: press('Delete') },
  { component: 'ConfirmDialog', ...opened, act: cancelDialog },
  { component: 'InlineConfirm', ...opened, act: press('Cancel') },
  { component: 'ToolPicker open', ...opened, act: press('Done') },
  { component: 'ToolPicker open', ...opened, act: cancelDialog },
  {
    component: 'ToolPicker selected',
    ...chosen,
    reported: ['a', 'b'],
    act: async () => {
      await pick('checkbox')();
      await press('Done')();
    },
  },
  {
    component: 'ToolCallRail',
    ...closed,
    act: () => fireEvent.click(document.querySelector('.cinder-tool-call-rail__summary')!),
  },
  { component: 'ToolCallPanel', ...opened, act: press(/Close/) },
  { component: 'Navigation', ...closed, act: press('Menu') },
  {
    component: 'RadioGroup',
    start: { text: 'a' },
    reported: 'b',
    parentWrites: { text: 'b' },
    act: pick('radio'),
  },
  {
    component: 'ChoiceGrid',
    start: { text: 'a' },
    reported: 'b',
    parentWrites: { text: 'b' },
    act: pick('radio'),
  },
  { component: 'ChoiceGrid multiple', ...chosen, reported: ['a', 'b'], act: pick('checkbox') },
  {
    component: 'MultiSelect',
    ...chosen,
    reported: ['a', 'b'],
    act: async () => {
      await fireEvent.click(document.querySelector('#fruit')!);
      await fireEvent.mouseDown(screen.getByRole('option', { name: 'Banana', hidden: true }));
    },
  },
  {
    component: 'Accordion',
    ...chosen,
    reported: ['b'],
    act: () => fireEvent.click(screen.getByText('Banana')),
  },
  {
    component: 'Tree selected',
    ...chosen,
    reported: ['b'],
    act: pick('treeitem', /Banana/),
  },
  {
    component: 'Tree expanded',
    ...chosen,
    reported: ['a', 'b'],
    act: async () => {
      const item = screen.getByRole('treeitem', { name: /Banana/, hidden: true });
      item.focus();
      await fireEvent.keyDown(item, { key: 'ArrowRight' });
    },
  },
  {
    component: 'DataTable',
    ...chosen,
    reported: ['a', 'b'],
    act: pick('checkbox', 'Select Banana'),
  },
  {
    component: 'Pagination',
    start: { page: 1 },
    reported: 2,
    parentWrites: { page: 3 },
    act: press('Go to next page'),
  },
  {
    component: 'Textarea',
    start: { text: 'a' },
    reported: 'b',
    parentWrites: { text: 'b' },
    act: () => fireEvent.input(screen.getByLabelText('Notes'), { target: { value: 'b' } }),
  },
  {
    component: 'SideNavigationGroup',
    ...opened,
    act: () => fireEvent.click(document.querySelector('summary')!),
  },
  {
    component: 'Sidebar',
    ...opened,
    act: () => fireEvent.click(document.querySelector('summary')!),
  },
  {
    component: 'StackedListItem',
    ...closed,
    act: () => fireEvent.click(document.querySelector('summary')!),
  },
  { component: 'Text', ...opened, act: press('Show less') },
  {
    component: 'TableOfContents',
    ...closed,
    act: () => fireEvent.click(document.querySelector('summary')!),
  },
  {
    component: 'TableOfContents',
    ...opened,
    act: () => fireEvent.click(document.querySelector('summary')!),
  },
] as const satisfies readonly Case[];

export type ChangeCallbackCase = (typeof cases)[number];

function mount(component: ChangeCallbackCase['component'], start: Values) {
  const reports: unknown[] = [];
  const report = (value: unknown) => reports.push(value);
  const view = render(Fixture, { props: { component, report, ...structuredClone(start) } });
  return { reports, view };
}

describe('change callbacks', () => {
  for (const [index, { component, start, act, reported, parentWrites }] of cases.entries()) {
    test(`${component} reports its own change once (case ${index})`, async () => {
      const { reports } = mount(component, start);
      await tick();
      expect(reports).toEqual([]);
      await act();
      await tick();
      expect(reports).toEqual([reported]);
    });

    test(`${component} does not report a parent's write (case ${index})`, async () => {
      const { reports, view } = mount(component, start);
      await tick();
      await view.rerender(structuredClone(parentWrites));
      await tick();
      expect(reports).toEqual([]);
    });
  }

  for (const [component, value] of [
    ['MultiSelect', 'ids'],
    ['DataTable', 'ids'],
    ['Textarea', 'text'],
  ] as const) {
    test(`${component} does not report a form reset`, async () => {
      const { reports, view } = mount(component, { ids: ['a'], text: 'a' });
      await tick();
      await view.rerender({ ids: ['b'], text: 'b' });
      const bound = screen.getByTestId('bound');
      expect(bound.dataset[value]).toBe('b');
      document.querySelector('form')!.reset();
      await waitUntil(() => bound.dataset[value] !== 'b', { message: 'the reset value' });
      expect(reports).toEqual([]);
    });
  }
});
