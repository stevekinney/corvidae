/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { flushSync } = await import('svelte');
const { default: PageWideDropZone } = await import('./page-wide.example.svelte');

afterEach(cleanup);

function drop(...files: File[]) {
  const event = new Event('drop', { cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'] } });
  window.dispatchEvent(event);
  flushSync();
}

test('renders repeated file names and rejection messages', () => {
  const { getAllByRole } = render(PageWideDropZone);
  const image = new File(['image'], 'duplicate.png', { type: 'image/png' });
  const rejected = new File(['file'], 'duplicate.pdf', { type: 'application/pdf' });

  drop(image);
  drop(image, rejected, rejected);

  expect(getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'duplicate.png',
    'duplicate.png',
  ]);
  const alerts = getAllByRole('alert');
  expect(alerts).toHaveLength(2);
  expect(alerts[0]?.textContent).toBe(alerts[1]?.textContent);
});
