/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./description-list-snippet-item.fixture.svelte');

afterEach(() => cleanup());

test('one definition snippet draws each row from the item it receives', () => {
  const { container } = render(Fixture);
  const links = [...container.querySelectorAll('dd a')].map((link) => [
    link.getAttribute('href'),
    link.textContent,
  ]);
  expect(links).toEqual([
    ['/people/ada', 'Profile of Ada Lovelace'],
    ['/people/grace', 'Profile of Grace Hopper'],
  ]);
  // A snippet that takes no argument is drawn as before.
  expect(container.querySelector('dd strong')?.textContent).toBe('Platform');
});
