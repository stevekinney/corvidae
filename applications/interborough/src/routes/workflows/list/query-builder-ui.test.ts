import { requireElement } from '~/tests/dom.test-support.ts';

import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';

import type { AttributeFilter } from '~/src/lib/attribute-filters.ts';
import QueryBuilder from './query-builder.svelte';

type Reported = [AttributeFilter[], { failedStep?: string; retrying?: boolean }];

function renderQueryBuilder(props: {
  attributes?: AttributeFilter[];
  failedStep?: string;
  retrying?: boolean;
  knownAttributeKeys?: string[];
}) {
  const reported: Reported[] = [];
  const view = render(QueryBuilder, {
    props: {
      attributes: [],
      knownAttributeKeys: [],
      ...props,
      onAttributesChange: (next, failure) => {
        reported.push([next, failure]);
      },
    },
  });
  return { ...view, reported };
}

/** The dialog a condition opens; the builder's other dialog asks before it removes a rule. */
const EDITOR = '[role="dialog"][aria-label="Condition"]';

/** Each condition as it reads on the page. */
function conditions(container: Element): string[] {
  return [...container.querySelectorAll('[data-irb-part]')].map((part) =>
    (part.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );
}

/** Presses the first condition and returns its editor. */
async function openFirst(container: Element): Promise<HTMLElement> {
  await fireEvent.click(
    requireElement(container.querySelector('[data-irb-part]'), HTMLButtonElement),
  );
  return requireElement(document.querySelector(EDITOR), HTMLElement);
}

function input(editor: Element, control: 'field' | 'value'): HTMLInputElement {
  return requireElement(editor.querySelector(`[id$="-editor-${control}"]`), HTMLInputElement);
}

describe('QueryBuilder', () => {
  test('reads each seeded filter as a sentence, a range included', () => {
    const { container } = renderQueryBuilder({
      attributes: [
        { key: 'customerTier', value: 'gold' },
        { key: 'amount', gt: 100, lt: 900 },
      ],
      knownAttributeKeys: ['customerTier', 'amount'],
    });

    expect(conditions(container)).toEqual([
      'customerTier is gold',
      'amount is more than 100',
      'amount is less than 900',
    ]);
  });

  test('with no filters it offers Add condition and no blank row', () => {
    const { container, getByRole } = renderQueryBuilder({});

    expect(conditions(container)).toEqual([]);
    expect(getByRole('button', { name: 'Add condition' })).not.toBeNull();
  });

  test('typing a value reports the updated filter', async () => {
    const { container, reported } = renderQueryBuilder({
      attributes: [{ key: 'customerTier', value: 'gold' }],
    });

    await fireEvent.input(input(await openFirst(container), 'value'), {
      target: { value: 'silver' },
    });

    expect(reported.at(-1)?.[0]).toEqual([{ key: 'customerTier', value: 'silver' }]);
  });

  test('any field key can be typed, listed or not', async () => {
    const { container, reported } = renderQueryBuilder({
      attributes: [{ key: 'customerTier', value: 'gold' }],
      knownAttributeKeys: ['customerTier'],
    });

    const field = input(await openFirst(container), 'field');
    await fireEvent.input(field, { target: { value: 'custom.owner' } });
    await fireEvent.keyDown(field, { key: 'Enter' });

    expect(reported.at(-1)?.[0]).toEqual([{ key: 'custom.owner', value: 'gold' }]);
  });

  test('a seeded Failed at step and Retrying show by their names, with their values (COR-2535)', () => {
    const { container } = renderQueryBuilder({
      failedStep: 'charge-card',
      retrying: false,
      knownAttributeKeys: ['customerTier'],
    });

    expect(conditions(container)).toEqual(['Failed at step is charge-card', 'Retrying is no']);
  });

  test('choosing Failed at step for a condition reports the step as the list’s own filter, not an attribute (COR-2535)', async () => {
    const { container, reported } = renderQueryBuilder({
      attributes: [{ key: 'customerTier', value: 'gold' }],
      knownAttributeKeys: ['customerTier'],
    });

    const field = input(await openFirst(container), 'field');
    await fireEvent.input(field, { target: { value: 'Failed at step' } });
    await fireEvent.keyDown(field, { key: 'Enter' });

    expect(reported.at(-1)).toEqual([[], { failedStep: 'gold' }]);
  });

  test('an observed number or boolean attribute gets its own kind of value', async () => {
    const number = renderQueryBuilder({
      attributes: [{ key: 'retryCount', value: 3 }],
      knownAttributeKeys: ['retryCount'],
    });
    const numberEditor = await openFirst(number.container);
    expect(input(numberEditor, 'value').getAttribute('role')).toBe('spinbutton');
    number.unmount();

    const boolean = renderQueryBuilder({
      attributes: [{ key: 'isFlaky', value: true }],
      knownAttributeKeys: ['isFlaky'],
    });
    expect(conditions(boolean.container)).toEqual(['isFlaky is yes']);
    const editor = await openFirst(boolean.container);
    const choices = [...editor.querySelectorAll('[role="radio"]')];
    expect(choices.map((choice) => choice.textContent?.trim())).toEqual(['Yes', 'No']);
  });

  test('Add condition opens an editor and leaves the address alone until there is a value', async () => {
    const { container, getByRole, reported } = renderQueryBuilder({
      knownAttributeKeys: ['customerTier'],
    });

    await fireEvent.click(getByRole('button', { name: 'Add condition' }));

    await waitFor(() => expect(document.querySelector(EDITOR)).not.toBeNull());
    expect(conditions(container)).toHaveLength(1);
    expect(reported.at(-1)).toEqual([[], {}]);
  });

  test('removing the only condition leaves none', async () => {
    const { container, reported } = renderQueryBuilder({
      attributes: [{ key: 'customerTier', value: 'gold' }],
    });

    const editor = await openFirst(container);
    const remove = [...editor.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Remove',
    );
    await fireEvent.click(requireElement(remove, HTMLButtonElement));

    expect(reported.at(-1)).toEqual([[], {}]);
    expect(conditions(container)).toEqual([]);
  });

  test('Raw shows the JSON preview, and Visual brings the conditions back', async () => {
    const { container, getByRole, getByText } = renderQueryBuilder({
      attributes: [{ key: 'customerTier', value: 'gold' }],
    });

    await fireEvent.click(getByRole('radio', { name: 'Raw' }));
    expect(getByText(/customerTier/)).not.toBeNull();
    expect(conditions(container)).toEqual([]);

    await fireEvent.click(getByRole('radio', { name: 'Visual' }));
    expect(conditions(container)).toEqual(['customerTier is gold']);
  });
});
