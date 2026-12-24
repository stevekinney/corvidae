/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import type { DateRangeFieldProps, DateRangeValue } from './date-range-field.types.ts';

setupHappyDom();

const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/svelte');
const { default: DateRangeField } = await import('./date-range-field.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const JUNE: DateRangeValue = { start: '2026-06-10', end: '2026-06-12' };

/** Mounts the field inside a form and reads what the form would submit. */
function renderInForm(props: Omit<DateRangeFieldProps, 'id'>) {
  const form = document.body.appendChild(document.createElement('form'));
  const changes: DateRangeValue[] = [];
  const view = render(DateRangeField, {
    target: form,
    props: { id: 'drf', onValueChange: (value) => changes.push(value), ...props },
  });
  return {
    form,
    view,
    changes,
    start: requiredInstance(form.querySelector('#drf-start'), HTMLInputElement),
    end: requiredInstance(form.querySelector('#drf-end'), HTMLInputElement),
    submitted: () => Object.fromEntries(new FormData(form)),
  };
}

describe('DateRangeField in a native form', () => {
  test.each([
    ['day', JUNE],
    ['minute', { start: '2026-06-10T09:30', end: '2026-06-12T17:45' }],
  ] as const)('submits name.start and name.end at %s granularity', (granularity, value) => {
    const { submitted } = renderInForm({ name: 'stay', granularity, value });
    expect(submitted()).toEqual({ 'stay.start': value.start!, 'stay.end': value.end! });
  });

  test('empty fields submit empty strings, and disabled ones submit nothing', () => {
    expect(renderInForm({ name: 'stay' }).submitted()).toEqual({
      'stay.start': '',
      'stay.end': '',
    });
    cleanup();
    document.body.replaceChildren();
    expect(renderInForm({ name: 'stay', value: JUNE, disabled: true }).submitted()).toEqual({});
  });

  test('required reaches both visible inputs, and blocks an empty form', () => {
    const { start, end, form } = renderInForm({ name: 'stay', required: true });
    expect([start.required, end.required]).toEqual([true, true]);
    expect(form.checkValidity()).toBe(false);
  });

  test('submits the range chosen from the calendar', async () => {
    const { form, submitted } = renderInForm({ name: 'stay', value: JUNE });
    await fireEvent.click(form.querySelector('.cinder-date-range-field__calendar-trigger')!);
    await fireEvent.click(document.querySelector('[id$="-day-2026-06-15"]')!);
    await fireEvent.click(document.querySelector('[id$="-day-2026-06-18"]')!);
    expect(submitted()).toEqual({ 'stay.start': '2026-06-15', 'stay.end': '2026-06-18' });
  });

  test('submits a preset over a malformed draft, even when it keeps the value', async () => {
    const { form, start, submitted } = renderInForm({
      name: 'stay',
      value: JUNE,
      presets: [{ id: 'june', label: 'June', resolve: () => JUNE }],
    });
    await fireEvent.change(start, { target: { value: '2026-02-30' } });
    await fireEvent.click(form.querySelector('.cinder-date-range-field__preset-btn')!);
    expect(submitted()).toEqual({ 'stay.start': JUNE.start!, 'stay.end': JUNE.end! });
    expect(start.validationMessage).toBe('');
  });

  test.each([
    ['start', '2026-06-20', { 'stay.start': '2026-06-12', 'stay.end': '2026-06-12' }],
    ['end', '2026-06-01', { 'stay.start': '2026-06-10', 'stay.end': '2026-06-10' }],
  ] as const)('submits the clamped value after an out-of-order %s', async (side, typed, sent) => {
    const view = renderInForm({ name: 'stay', value: JUNE });
    await fireEvent.change(view[side], { target: { value: typed } });
    expect(view.submitted()).toEqual(sent);
  });

  test.each([
    ['start', '2026-06-20'],
    ['end', '2026-06-01'],
  ] as const)('rewrites the %s text when clamping keeps the value', async (side, typed) => {
    const oneDay = { start: '2026-06-10', end: '2026-06-10' };
    const view = renderInForm({ name: 'stay', value: oneDay });
    await fireEvent.input(view[side], { target: { value: typed } });
    await fireEvent.change(view[side], { target: { value: typed } });
    expect(view.submitted()).toEqual({ 'stay.start': '2026-06-10', 'stay.end': '2026-06-10' });
  });

  test('follows a later value that repeats what was typed before clamping', async () => {
    const view = renderInForm({ name: 'stay', value: JUNE });
    await fireEvent.input(view.start, { target: { value: '2026-06-20' } });
    await fireEvent.change(view.start, { target: { value: '2026-06-20' } });
    await view.view.rerender({ value: { start: '2026-06-20', end: '2026-06-30' } });
    expect(view.submitted()).toEqual({ 'stay.start': '2026-06-20', 'stay.end': '2026-06-30' });
  });

  test('a form reset empties the value along with the text', async () => {
    const { form, start, submitted } = renderInForm({ name: 'stay', value: JUNE });
    await fireEvent.change(start, { target: { value: '2026-02-30' } });
    form.reset();
    await waitFor(() => {
      expect(submitted()).toEqual({ 'stay.start': '', 'stay.end': '' });
      expect(form.querySelector('[aria-pressed="true"]') === null).toBe(true);
      expect(start.validationMessage).toBe('');
    });
    // The value emptied too: the calendar draws no range.
    await fireEvent.click(form.querySelector('.cinder-date-range-field__calendar-trigger')!);
    expect(document.querySelector('.cinder-calendar__day[data-range-start]')).toBeNull();
  });
});
