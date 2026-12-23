/// <reference lib="dom" />
/**
 * COR-2907: a mounted Table writes the form it may take on itself (`data-cinder-stack-form`) and
 * keeps it current as cells come and go, so the stacking rules need no `:has()` of the table. Its
 * server HTML is `table-first-paint.ssr.integration.test.ts`.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { stackFormOf } from './table-stack-form.svelte';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: ServerFixture } = await import('./table-server.fixture.svelte');

describe('the form a table may take', () => {
  test.each([
    { fit: true, controls: false, fills: false, form: 'card' },
    { fit: true, controls: true, fills: false, form: 'card' },
    { fit: true, controls: true, fills: true, form: 'control' },
    { fit: false, controls: false, fills: false, form: 'none' },
    { fit: false, controls: true, fills: false, form: 'control' },
    { fit: false, controls: true, fills: true, form: 'control' },
  ])('fit $fit, controls $controls, filling $fills: $form', ({ fit, controls, fills, form }) => {
    expect(stackFormOf(fit, controls, fills)).toBe(form as ReturnType<typeof stackFormOf>);
  });
});

describe('Table', () => {
  test.each([
    { shape: 'fit', form: 'card' },
    { shape: 'fit-switch', form: 'card' },
    { shape: 'fit-select', form: 'control' },
    { shape: 'controls', form: 'control' },
    { shape: 'plain', form: 'none' },
  ] as const)('a $shape table says it takes the $form form once mounted', ({ shape, form }) => {
    const view = render(ServerFixture, { shape });
    flushSync();
    expect(view.container.querySelector('table')?.getAttribute('data-cinder-stack-form')).toBe(
      form,
    );
    view.unmount();
  });

  test('follows its controls as they come, change and go', async () => {
    const view = render(ServerFixture, { shape: 'fit' });
    const form = () =>
      view.container.querySelector('table')?.getAttribute('data-cinder-stack-form');
    flushSync();
    expect(form()).toBe('card');
    await view.rerender({ shape: 'fit-select' });
    expect(form()).toBe('control');
    await view.rerender({ shape: 'fit-switch' });
    expect(form()).toBe('card');
    await view.rerender({ shape: 'fit' });
    expect(form()).toBe('card');
    view.unmount();
  });
});
