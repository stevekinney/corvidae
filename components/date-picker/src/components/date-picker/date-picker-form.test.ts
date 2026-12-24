/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import type { DatePickerProps } from './date-picker.types.ts';

setupHappyDom();

const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/svelte');
const { default: DatePicker } = await import('./date-picker.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Mounts the field inside a form and reads what the form would submit. */
function renderInForm(props: Omit<DatePickerProps, 'id'>) {
  const form = document.body.appendChild(document.createElement('form'));
  const changes: Array<string | undefined> = [];
  render(DatePicker, {
    target: form,
    props: { id: 'dp', onValueChange: (value) => changes.push(value), ...props },
  });
  return {
    form,
    changes,
    input: requiredInstance(form.querySelector('#dp'), HTMLInputElement),
    submitted: () => [...new FormData(form)],
  };
}

describe('DatePicker in a native form', () => {
  test.each([
    ['day', '2026-06-29'],
    ['minute', '2026-06-29T09:30'],
    ['second', '2026-06-29T09:30:15'],
  ] as const)('submits its %s text under name', (granularity, value) => {
    const { submitted } = renderInForm({ name: 'due', granularity, value });
    expect(submitted()).toEqual([['due', value]]);
  });

  test('an empty field submits an empty string, and a disabled one submits nothing', () => {
    expect(renderInForm({ name: 'due' }).submitted()).toEqual([['due', '']]);
    cleanup();
    document.body.replaceChildren();
    expect(renderInForm({ name: 'due', value: '2026-06-29', disabled: true }).submitted()).toEqual(
      [],
    );
  });

  test('required reaches the visible input, and blocks an empty form', () => {
    const { input, form } = renderInForm({ name: 'due', label: 'Due', required: true });
    expect(input.required).toBe(true);
    expect(form.checkValidity()).toBe(false);
  });

  test('submits the date chosen from the calendar', async () => {
    const { form, submitted } = renderInForm({ name: 'due', value: '2026-06-10' });
    await fireEvent.click(form.querySelector('.cinder-date-picker__trigger')!);
    await fireEvent.click(document.querySelector('[id$="-day-2026-06-15"]')!);
    expect(submitted()).toEqual([['due', '2026-06-15']]);
  });

  test.each([undefined, '2026-06-20'])(
    'submits the clamped value after an out-of-range entry, starting from %s',
    async (value) => {
      const { input, changes, submitted } = renderInForm({
        name: 'due',
        value,
        max: '2026-06-20',
      });
      await fireEvent.change(input, { target: { value: '2026-07-01' } });
      expect(changes.at(-1)).toBe(value === undefined ? '2026-06-20' : undefined);
      expect(submitted()).toEqual([['due', '2026-06-20']]);
    },
  );

  test('submits the value it holds after a form reset', async () => {
    const { form, submitted } = renderInForm({ name: 'due', value: '2026-06-10' });
    form.reset();
    await waitFor(() => expect(submitted()).toEqual([['due', '']]));
  });
});
