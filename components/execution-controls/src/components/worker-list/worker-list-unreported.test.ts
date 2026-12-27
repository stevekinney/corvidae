/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { WorkerListProps, WorkerPresentation } from './worker-list.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: WorkerList } = await import('./worker-list.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const bare: WorkerPresentation = {
  id: 'wrk-1',
  name: 'Studio laptop',
  status: 'offline',
  standing: { label: 'Paired', tone: 'neutral' },
};

/** What the one row says under its title. */
function said(worker: WorkerPresentation, props: Partial<WorkerListProps> = {}): string {
  const { container } = render(WorkerList, { label: 'Workers', workers: [worker], ...props });
  const words = [...container.querySelectorAll('.cinder-grouped-list-item__subtitle')]
    .map((line) => line.textContent.replace(/\s+/g, ' ').trim())
    .join(' ');
  cleanup();
  return words;
}

// COR-3264
describe('what a Worker is given without', () => {
  test('is said to be unknown unless the host asks otherwise', () => {
    const words = 'Paired Not available for new work Location unknown Never seen';
    expect(said(bare)).toBe(words);
    expect(said(bare, { unreportedVisible: undefined })).toBe(words);
    expect(said(bare, { unreportedVisible: true })).toBe(words);
  });

  test('is left out of the row, line and all, with `unreportedVisible={false}`', () => {
    expect(said(bare, { unreportedVisible: false })).toBe('Paired');
    expect(said({ ...bare, status: 'connected' }, { unreportedVisible: false })).toBe('Paired');
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [bare],
      unreportedVisible: false,
    });
    expect(container.querySelector('[data-worker-place]')).toBeNull();
  });

  test.each<[string, Partial<WorkerPresentation>, string]>([
    ['a location', { location: { kind: 'own-server' } }, 'Runs on your server'],
    ['a location the host calls unknown', { location: { kind: 'unknown' } }, 'Location unknown'],
    ['a time that is not one', { lastSeenAt: 1e20 }, 'Last seen time unknown'],
    ['a reason', { eligibility: { kind: 'ineligible', reason: 'No capacity' } }, 'No capacity'],
    [
      'a blank reason',
      { eligibility: { kind: 'ineligible', reason: ' ' } },
      'Not available for new work',
    ],
    ['a status that says so', { status: 'draining' }, 'Finishing its current work'],
    ['no write access', { readOnly: true }, 'Read only'],
    ['an empty set of capabilities', { capabilities: [] }, 'No capabilities'],
  ])('leaves %s in the row', (_, given, words) => {
    expect(said({ ...bare, ...given }, { unreportedVisible: false })).toBe(`Paired ${words}`);
  });
});
