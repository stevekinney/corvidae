/// <reference lib="dom" />
/**
 * COR-3744: a named `SegmentedControl` is native radio buttons or checkboxes in plain labels. They
 * hold the role, the state and the focus, and show the control's state whatever the browser did.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/segmented-control-fixture.svelte');
const { default: Choice } = await import('./segmented-control-choice.fixture.svelte');

afterEach(() => cleanup());

const options = [
  { value: 'list', label: 'List' },
  { value: 'board', label: 'Board' },
  { value: 'week', label: 'Week', disabled: true },
  { value: 'map', label: 'Map' },
];
const radio = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });
const chosen = () =>
  screen
    .getAllByRole<HTMLInputElement>('radio')
    .filter((input) => input.checked)
    .map((input) => input.value);
const focusedValue = () => (document.activeElement as HTMLInputElement | null)?.value;

describe('a named SegmentedControl', () => {
  test('gives its label no role, state or tab stop', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', name: 'view', value: 'list', label: 'View', options },
    });
    for (const label of container.querySelectorAll('label')) {
      for (const attribute of ['role', 'aria-checked', 'aria-pressed', 'tabindex']) {
        expect(label.hasAttribute(attribute)).toBe(false);
      }
      expect(label.control?.getAttribute('type')).toBe('radio');
    }
  });

  test('arrow keys, Home and End choose and move focus past a disabled option', async () => {
    render(Fixture, { props: { id: 'view', name: 'view', value: 'list', label: 'View', options } });
    radio('List').focus();
    for (const [key, value] of [
      ['ArrowRight', 'board'],
      ['ArrowRight', 'map'],
      ['ArrowRight', 'list'],
      ['End', 'map'],
      ['Home', 'list'],
      ['ArrowLeft', 'map'],
    ] as const) {
      await fireEvent.keyDown(document.activeElement!, { key });
      expect(chosen()).toEqual([value]);
      expect(focusedValue()).toBe(value);
    }
  });

  test('a vertical one leaves Left and Right without effect, also the browser’s own', async () => {
    render(Fixture, {
      props: {
        id: 'view',
        name: 'view',
        value: 'list',
        label: 'View',
        options,
        orientation: 'vertical',
      },
    });
    radio('List').focus();
    for (const key of ['ArrowLeft', 'ArrowRight']) {
      const allowed = await fireEvent.keyDown(radio('List'), { key });
      expect([key, allowed]).toEqual([key, false]);
      expect(chosen()).toEqual(['list']);
    }
    await fireEvent.keyDown(radio('List'), { key: 'ArrowDown' });
    expect(chosen()).toEqual(['board']);
  });

  test('a choice reaches a form as input and change, by pointer and by key', async () => {
    const form = document.createElement('form');
    document.body.append(form);
    const heard: string[] = [];
    form.addEventListener('change', () =>
      heard.push(...new FormData(form).getAll('view').map(String)),
    );
    // happy-dom hands out a proxy of a form, which Svelte would not know as its own mount target.
    const target = document.createElement('div');
    form.append(target);
    render(Fixture, {
      target,
      props: { id: 'view', name: 'view', value: 'list', label: 'View', options },
    });
    await fireEvent.click(radio('Board'));
    radio('Board').focus();
    await fireEvent.keyDown(radio('Board'), { key: 'ArrowRight' });
    expect(heard).toEqual(['board', 'map']);
    form.remove();
  });

  test('Enter chooses and does not submit the form', async () => {
    render(Fixture, { props: { id: 'view', name: 'view', value: 'list', label: 'View', options } });
    const allowed = await fireEvent.keyDown(radio('Board'), { key: 'Enter' });
    expect(allowed).toBe(false);
    expect(chosen()).toEqual(['board']);
  });

  test('a choice the page refuses leaves the radios as they were', async () => {
    const onValueChange = jest.fn();
    render(Choice, { props: { value: 'list', accepts: false, onValueChange } });
    await fireEvent.click(radio('board'));
    await tick();
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(chosen()).toEqual(['list']);
  });

  test('a click on the chosen radio clears it where no choice is required', async () => {
    const props = { id: 'view', name: 'view', value: 'list', label: 'View', options };
    render(Fixture, { props: { ...props, selectionRequired: false } });
    await fireEvent.click(radio('List'));
    await tick();
    expect(chosen()).toEqual([]);
    cleanup();

    render(Fixture, { props });
    await fireEvent.click(radio('List'));
    await tick();
    expect(chosen()).toEqual(['list']);
  });

  test('a chosen option that is disabled keeps its choice and its place in the tab order', async () => {
    render(Fixture, { props: { id: 'view', name: 'view', value: 'week', label: 'View', options } });
    const week = radio('Week');
    expect(week.disabled).toBe(false);
    expect(week.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(week);
    expect(chosen()).toEqual(['week']);
    week.focus();
    await fireEvent.keyDown(week, { key: 'ArrowRight' });
    expect(chosen()).toEqual(['map']);
    expect(week.disabled).toBe(true);
  });

  test('a reset returns the choice the control was given, also one never changed', async () => {
    const form = document.createElement('form');
    document.body.append(form);
    render(Fixture, {
      target: form,
      props: { id: 'view', name: 'view', value: 'board', label: 'View', options },
    });
    form.reset();
    expect(chosen()).toEqual(['board']);
    await fireEvent.click(radio('Map'));
    form.reset();
    expect(chosen()).toEqual(['board']);
    form.remove();
  });

  test('an option’s aria attributes, title and focus handlers are the input’s', () => {
    const onfocus = jest.fn();
    render(Choice, {
      props: {
        value: 'list',
        option: { 'aria-label': 'As a list', title: 'Rows', id: 'as-list', onfocus },
      },
    });
    const list = radio('As a list');
    expect(list.title).toBe('Rows');
    expect(list.closest('label')?.id).toBe('as-list');
    expect(list.closest('label')?.hasAttribute('aria-label')).toBe(false);
    list.focus();
    expect(onfocus).toHaveBeenCalledTimes(1);
  });
});
