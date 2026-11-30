/// <reference lib="dom" />
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/dropdown-compound-fixture.svelte');

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

async function openMenu() {
  const result = render(Fixture);
  await fireEvent.click(requiredInstance(result.container.querySelector('.trigger'), HTMLElement));
  await waitFor(() => expect(document.body.querySelector('[role="menu"]')).not.toBeNull());
  return { ...result, container: document.body };
}

describe('DropdownLabel', () => {
  test('renders the label text inside the menu', async () => {
    const { container } = await openMenu();
    const label = container.querySelector('.cinder-dropdown-label');
    expect(label).not.toBeNull();
    expect(label?.textContent).toContain('Document');
  });

  test('carries the id its group references via aria-labelledby', async () => {
    const { container } = await openMenu();
    const label = container.querySelector('#actions-menu-document-label');
    expect(label).not.toBeNull();
    const group = container.querySelector(
      '[role="group"][aria-labelledby="actions-menu-document-label"]',
    );
    expect(group).not.toBeNull();
  });

  test('is not itself an interactive menuitem', async () => {
    const { container } = await openMenu();
    const label = container.querySelector('#actions-menu-document-label');
    expect(label?.getAttribute('role')).not.toBe('menuitem');
  });
});

describe('DropdownLabel lines its text up with its items (COR-2681)', () => {
  const source = readFileSync(new URL('./dropdown-label.svelte', import.meta.url), 'utf8');

  test('it measures its group’s first checkable item, past a leading icon, and sets the label indent', () => {
    expect(source).toContain('{@attach alignWithItems}');
    expect(source).toContain(
      ":scope > .cinder-dropdown-item:is([role='menuitemradio'], [role='menuitemcheckbox'])",
    );
    expect(source).toContain("'--_cinder-dropdown-label-indent'");
  });
});
