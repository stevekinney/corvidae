/// <reference lib="dom" />
/**
 * COR-2907: a mounted Table writes the form it may take on itself (`data-cinder-stack-form`), from
 * the facts its `:has()` fallback reads, and keeps it current as cells come and go, so the stacking
 * rules need no `:has()` of the table once script runs.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { keepStackFormCurrent } from './table-stack.ts';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: ServerFixture } = await import('./table-server.fixture.svelte');

/** A table with one body row holding `cells`, each a `data-cinder-controls` value or `null`. */
function tableOf(cells: readonly (string | null)[], fit: boolean): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'cinder-table';
  if (fit) table.setAttribute('data-cinder-fit', '');
  const body = table.appendChild(document.createElement('tbody'));
  body.className = 'cinder-table__body';
  const row = body.appendChild(document.createElement('tr'));
  row.className = 'cinder-table__row';
  for (const controls of cells) row.append(cellOf(controls));
  return table;
}

function cellOf(controls: string | null): HTMLTableCellElement {
  const cell = document.createElement('td');
  cell.className = 'cinder-table__cell';
  if (controls !== null) cell.setAttribute('data-cinder-controls', controls);
  return cell;
}

/** The form `keepStackFormCurrent` writes on `table`. */
function formOf(table: HTMLTableElement): string | null {
  const release = keepStackFormCurrent(table);
  const form = table.getAttribute('data-cinder-stack-form');
  release();
  return form;
}

describe('the form a table may take', () => {
  test.each([
    { fit: true, cells: [null], form: 'card' },
    { fit: true, cells: [null, 'fit'], form: 'card' },
    { fit: true, cells: [null, ''], form: 'control' },
    { fit: false, cells: [null], form: 'none' },
    { fit: false, cells: [null, 'fit'], form: 'control' },
    { fit: false, cells: [''], form: 'control' },
  ])('fit $fit, controls $cells is the $form form', ({ fit, cells, form }) => {
    expect(formOf(tableOf(cells, fit))).toBe(form);
  });

  test('reads only the table’s own body rows, not a table nested in a cell', () => {
    const table = tableOf([null], true);
    table.querySelector('td')!.append(tableOf([''], true));
    expect(formOf(table)).toBe('card');
  });
});

describe('keepStackFormCurrent', () => {
  test('writes the form, follows a filling control added and removed, and clears on release', async () => {
    const table = tableOf([null], true);
    const release = keepStackFormCurrent(table);
    expect(table.getAttribute('data-cinder-stack-form')).toBe('card');

    const filling = cellOf('');
    table.querySelector('tr')!.append(filling);
    await Promise.resolve();
    expect(table.getAttribute('data-cinder-stack-form')).toBe('control');

    filling.remove();
    await Promise.resolve();
    expect(table.getAttribute('data-cinder-stack-form')).toBe('card');

    filling.removeAttribute('data-cinder-controls');
    table.querySelector('tr')!.append(filling);
    filling.setAttribute('data-cinder-controls', '');
    await Promise.resolve();
    expect(table.getAttribute('data-cinder-stack-form')).toBe('control');
    filling.setAttribute('data-cinder-controls', 'fit');
    await Promise.resolve();
    expect(table.getAttribute('data-cinder-stack-form')).toBe('card');

    release();
    expect(table.hasAttribute('data-cinder-stack-form')).toBe(false);
  });
});

describe('Table', () => {
  test.each([
    { shape: 'fit', form: 'card' },
    { shape: 'fit-switch', form: 'card' },
    { shape: 'fit-select', form: 'control' },
    { shape: 'controls', form: 'control' },
    { shape: 'plain', form: 'none' },
  ])('a $shape table says it takes the $form form once mounted', ({ shape, form }) => {
    const view = render(ServerFixture, { shape });
    flushSync();
    expect(view.container.querySelector('table')?.getAttribute('data-cinder-stack-form')).toBe(
      form,
    );
    view.unmount();
  });
});
