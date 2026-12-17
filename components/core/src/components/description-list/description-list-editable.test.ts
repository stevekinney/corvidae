/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { pushEscapeHandler, resetEscapeStack } from '@lostgradient/foundation/_internal/overlay.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: EditableFixture } = await import('./description-list-editable.fixture.svelte');

afterEach(() => {
  cleanup();
  resetEscapeStack();
});

function trigger(container: HTMLElement, term: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    `button.cinder-description-list__editable[aria-label^="Edit ${term}:"]`,
  );
  if (!button) throw new Error(`no editable value for ${term}`);
  return button;
}

describe('DescriptionList editable definitions', () => {
  test('a set value shows its text and an unset one a quiet Not set or custom word', () => {
    const { container } = render(EditableFixture);
    const set = trigger(container, 'Context');
    expect(set.textContent?.trim()).toBe('Home');
    expect(set.hasAttribute('data-cinder-empty')).toBe(false);
    const unset = trigger(container, 'Energy');
    expect(unset.textContent?.trim()).toBe('Not set');
    expect(unset.hasAttribute('data-cinder-empty')).toBe(true);
    expect(unset.getAttribute('aria-label')).toBe('Edit Energy: Not set');
    expect(trigger(container, 'Start').textContent?.trim()).toBe('Add');
  });

  test('an empty value that names an action is marked as a prompt, the Not set placeholder is not', () => {
    const { container } = render(EditableFixture);
    expect(trigger(container, 'Start').hasAttribute('data-cinder-prompt')).toBe(true);
    expect(trigger(container, 'Energy').hasAttribute('data-cinder-prompt')).toBe(false);
    expect(trigger(container, 'Context').hasAttribute('data-cinder-prompt')).toBe(false);
  });

  test('every value sits in the dd, the second column of its row, after its dt', () => {
    const { container } = render(EditableFixture);
    for (const row of container.querySelectorAll('.cinder-description-list__row')) {
      expect(row.children[0]?.tagName).toBe('DT');
      expect(row.children[1]?.tagName).toBe('DD');
      expect(
        row.children[1]?.querySelector('button.cinder-description-list__editable'),
      ).not.toBeNull();
    }
  });

  test('activating a value opens its control in place and focuses it', async () => {
    const { container } = render(EditableFixture);
    await fireEvent.click(trigger(container, 'Context'));
    await tick();
    const group = container.querySelector('[role="group"][aria-label="Edit Context"]');
    expect(group).not.toBeNull();
    expect(group?.closest('dd')).not.toBeNull();
    expect(document.activeElement?.tagName).toBe('INPUT');
    // Other rows stay as buttons: one editor is open at a time.
    expect(container.querySelectorAll('[role="group"]').length).toBe(1);
  });

  test('Escape closes the editor and returns focus to the value that opened it', async () => {
    const { container } = render(EditableFixture);
    await fireEvent.click(trigger(container, 'Context'));
    await tick();
    const input = document.activeElement as HTMLElement;
    await fireEvent.keyDown(input, { key: 'Escape' });
    await tick();
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(document.activeElement).toBe(trigger(container, 'Context'));
  });

  test('close() from the editor commits and returns focus', async () => {
    const { container, getByText } = render(EditableFixture);
    await fireEvent.click(trigger(container, 'Energy'));
    await tick();
    await fireEvent.click(getByText('Done'));
    await tick();
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(trigger(container, 'Energy').textContent?.trim()).toBe('High');
    expect(document.activeElement).toBe(trigger(container, 'Energy'));
  });

  test('opening a second row closes the first', async () => {
    const { container } = render(EditableFixture);
    await fireEvent.click(trigger(container, 'Context'));
    await tick();
    await fireEvent.click(trigger(container, 'Energy'));
    await tick();
    expect(container.querySelectorAll('[role="group"]').length).toBe(1);
    expect(container.querySelector('[role="group"][aria-label="Edit Energy"]')).not.toBeNull();
  });

  test("opening another row runs the first row's onClose", async () => {
    let closed = 0;
    const { container } = render(EditableFixture, { onClose: () => (closed += 1) });
    await fireEvent.click(trigger(container, 'Context'));
    await tick();
    await fireEvent.click(trigger(container, 'Energy'));
    await tick();
    expect(closed).toBe(1);
  });

  test('Escape in an editor closes only the editor, not an overlay beneath it', async () => {
    let outerEscapes = 0;
    pushEscapeHandler(() => (outerEscapes += 1));
    const { container } = render(EditableFixture);
    await fireEvent.click(trigger(container, 'Context'));
    await tick();
    await fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    await tick();
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(outerEscapes).toBe(0);
  });
});
