/// <reference lib="dom" />
import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

expect.extend(matchers as Parameters<typeof expect.extend>[0]);
setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: ParameterField } = await import('./parameter-field.svelte');

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

describe('ParameterField', () => {
  test('renders the inherited value and unit without override state', () => {
    const { container, getByText } = render(ParameterField, {
      props: { id: 'temperature', label: 'Temperature', base: 0.7, unit: 'K' },
    });

    expect(getByText('Temperature')).toBeVisible();
    expect(getByText('0.7')).toBeVisible();
    expect(getByText('K')).toBeVisible();
    expect(container.querySelector('.cinder-parameter-field')).not.toHaveAttribute(
      'data-cinder-overridden',
    );
    expect(container.querySelector('.cinder-parameter-field__reset')).toBeNull();
  });

  test('marks an override and resets it to the documented default', async () => {
    const changes: Array<number | undefined> = [];
    const { container, getByRole } = render(ParameterField, {
      props: {
        id: 'temperature',
        label: 'Temperature',
        base: 0.7,
        override: 1.2,
        unit: 'K',
        onOverrideChange: (value: number | undefined) => changes.push(value),
      },
    });

    expect(container.querySelector('.cinder-parameter-field')).toHaveAttribute(
      'data-cinder-overridden',
    );
    expect(container.querySelector('.cinder-parameter-field__value')).toHaveTextContent('1.2 K');

    const reset = getByRole('button', { name: 'Reset to default' });
    expect(reset.getAttribute('aria-describedby')).not.toBeNull();
    await fireEvent.click(reset);

    await waitFor(() => {
      expect(changes).toEqual([undefined]);
      expect(container.querySelector('.cinder-parameter-field__value')).toHaveTextContent('0.7 K');
      expect(container.querySelector('.cinder-parameter-field')).not.toHaveAttribute(
        'data-cinder-overridden',
      );
    });
  });

  test('renders unsaved and experimental badges as textual status', () => {
    const { container, getByText } = render(ParameterField, {
      props: {
        id: 'temperature',
        label: 'Temperature',
        base: 0.7,
        unsaved: true,
        experimental: true,
      },
    });

    expect(getByText('Unsaved')).toBeVisible();
    expect(getByText('Experimental')).toBeVisible();
    expect(container.querySelector('.cinder-parameter-field')).toHaveAttribute(
      'data-cinder-unsaved',
    );
  });

  test('publishes the visible label to the editor region', () => {
    const { container } = render(ParameterField, {
      props: {
        id: 'temperature',
        label: 'Temperature',
        base: 0.7,
      },
    });

    expect(
      container.querySelector('.cinder-parameter-field__editor')?.getAttribute('aria-labelledby'),
    ).toBe('temperature-label');
    expect(container.querySelector('output')).toHaveAccessibleName('Temperature');
  });
});

describe('ParameterField reset button', () => {
  test('answers hover, press and keyboard focus, and is at least 24px tall', async () => {
    const css = await Bun.file(new URL('./parameter-field.css', import.meta.url)).text();
    expect(css).toMatch(/__reset:hover \{\s*text-decoration: underline;/);
    expect(css).toMatch(/__reset:active \{/);
    expect(css).toMatch(
      /__reset:focus-visible \{[^}]*box-shadow: var\(--_cinder-focus-ring-shadow\);/s,
    );
    expect(css).toMatch(/__reset \{[^}]*min-block-size: 1\.5rem;/s);
  });
});

describe('ParameterField typography and edges', () => {
  test('the unit has one face in read-only and editable modes, and label and footer share the control edge', async () => {
    const css = await Bun.file(new URL('./parameter-field.css', import.meta.url)).text();
    expect(css).toMatch(/__unit \{[^}]*font-family: var\(--cinder-font-sans\)/s);
    expect(css).toMatch(
      /__header \{\s*padding-inline-start: var\(--_cinder-parameter-field-inset\)/,
    );
    expect(css).toMatch(
      /__footer \{\s*padding-inline-start: var\(--_cinder-parameter-field-inset\)/,
    );
  });
});

describe('ParameterField with a custom editor', () => {
  test('the unit follows the editor, and the default a reset returns to is written out', async () => {
    const { createRawSnippet } = await import('svelte');
    const children = createRawSnippet(() => ({ render: () => '<span class="editor">120</span>' }));
    const { container } = render(ParameterField, {
      props: {
        id: 'timeout',
        label: 'Timeout',
        base: 30,
        override: 120,
        unit: 'seconds',
        children,
      },
    });

    // The built-in value branch shows "30 seconds"; a custom editor used to lose the unit.
    expect(container.querySelector('.cinder-parameter-field__editor')).toHaveTextContent(
      '120 seconds',
    );
    // The reset tooltip cannot be opened by touch, so the default is visible text too.
    expect(container.querySelector('.cinder-parameter-field__default')).toHaveTextContent(
      'Default: 30 seconds',
    );
  });
});

test('formats the displayed and reset values and prevents a busy reset', async () => {
  const changes: unknown[] = [];
  const { container, getByRole, getByText } = render(ParameterField, {
    id: 'gain',
    label: 'Gain',
    base: 0.25,
    override: 0.5,
    formatValue: (value) => `${value * 100}%`,
    state: 'pending',
    resetDisabled: true,
    onOverrideChange: (value) => changes.push(value),
  });
  expect(container.querySelector('output')).toHaveTextContent('50%');
  expect(getByText('Pending')).toBeVisible();
  expect(getByText('Default: 25%')).toBeVisible();
  expect(getByRole('button', { name: 'Reset to default' })).toBeDisabled();
  expect(changes).toEqual([]);
});
