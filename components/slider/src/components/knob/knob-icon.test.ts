import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';
import Knob from './knob.svelte';

afterEach(cleanup);

const icon = createRawSnippet(() => ({ render: () => '<svg data-testid="wave"></svg>' }));

/** The class of each element directly inside the Knob, in document order. */
function parts(container: Element): string[] {
  return [...container.querySelector('.cinder-knob')!.children].map((part) => part.className);
}

describe.each([
  [true, ['cinder-knob__icon', 'cinder-knob__label', 'cinder-knob__control', 'cinder-knob__value']],
  [false, ['cinder-knob__icon', 'cinder-sr-only', 'cinder-knob__control', 'cinder-knob__value']],
])('a Knob icon with labelVisible %p', (labelVisible, expected) => {
  test('sits before the label, hidden from assistive technology, and leaves the name', () => {
    const { container, getByRole } = render(Knob, { label: 'Wave', icon, labelVisible });
    expect(parts(container)).toEqual(expected);
    const holder = container.querySelector('.cinder-knob__icon')!;
    expect(holder.getAttribute('aria-hidden')).toBe('true');
    expect(holder.querySelectorAll('[data-testid="wave"]')).toHaveLength(1);
    expect(getByRole('slider', { name: 'Wave' }).getAttribute('aria-label')).toBe('Wave');
  });
});

test('a Knob without an icon renders only its label, dial and value', () => {
  const { container } = render(Knob, { label: 'Wave' });
  expect(parts(container)).toEqual([
    'cinder-knob__label',
    'cinder-knob__control',
    'cinder-knob__value',
  ]);
});
