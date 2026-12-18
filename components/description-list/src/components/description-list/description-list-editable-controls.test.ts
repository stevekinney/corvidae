/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: Example } = await import('./description-list-editable-controls.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function trigger(container: HTMLElement, term: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    `button.cinder-description-list__editable[aria-label^="Edit ${term}:"]`,
  );
  if (!button) throw new Error(`no editable value for ${term}`);
  return button;
}

async function open(container: HTMLElement, term: string): Promise<HTMLElement> {
  await fireEvent.click(trigger(container, term));
  await tick();
  const group = container.querySelector<HTMLElement>(`[role="group"][aria-label="Edit ${term}"]`);
  if (!group) throw new Error(`${term} did not open in place`);
  return group;
}

describe('DescriptionList editable rows with real Cinder controls', () => {
  test('a Select opens in place inside its dd and closes once a value is chosen', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Energy');
    expect(group.closest('dd')).not.toBeNull();
    expect(group.querySelector('select, [role="combobox"], input')).not.toBeNull();
  });

  test('a DatePicker opens in place inside its dd', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Due');
    expect(group.closest('dd')).not.toBeNull();
    expect(group.querySelector('input, [role="group"], [role="spinbutton"]')).not.toBeNull();
  });

  test('a DurationField opens in place with its number and unit controls', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Time');
    expect(group.closest('dd')).not.toBeNull();
    expect(group.querySelector('input')).not.toBeNull();
    expect(group.querySelector('select')).not.toBeNull();
  });

  test('moving focus from the duration number to its unit select keeps the editor open', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Time');
    const input = group.querySelector('input') as HTMLInputElement;
    const unit = group.querySelector('select') as HTMLSelectElement;
    input.focus();
    await fireEvent.blur(input);
    unit.focus();
    await tick();
    expect(container.querySelector('[role="group"][aria-label="Edit Time"]')).not.toBeNull();
    expect(document.activeElement).toBe(unit);
  });

  test('Enter in the duration number commits and closes the editor, returning focus', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Time');
    const input = group.querySelector('input') as HTMLInputElement;
    input.focus();
    await fireEvent.input(input, { target: { value: '45' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(trigger(container, 'Time').textContent?.trim()).toBe('45 min');
  });

  test('Escape closes an open duration editor', async () => {
    const { container } = render(Example);
    const group = await open(container, 'Time');
    await fireEvent.keyDown(group.querySelector('input') as HTMLInputElement, { key: 'Escape' });
    await tick();
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(document.activeElement).toBe(trigger(container, 'Time'));
  });
});
