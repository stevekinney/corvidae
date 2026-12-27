/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import type { WorkerListProps, WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: WorkerList } = await import('./worker-list.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const icon = createRawSnippet(() => ({ render: () => '<svg data-testid="icon"></svg>' }));
const states: WorkerStatus[] = ['connected', 'draining', 'offline', 'revoked', 'stale', 'unknown'];
const standing = { label: 'Finishing setup', tone: 'pending' } as const;

// Overrides are untyped so a test can hand the component what a careless host might.
function worker(id: string, overrides: Record<string, unknown> = {}): WorkerPresentation {
  return {
    id,
    name: 'Reports worker',
    status: 'connected',
    eligibility: { kind: 'eligible' },
    location: { kind: 'own-server' },
    actions: [{ id: 'drain', label: 'Drain' }],
    ...overrides,
  };
}

function list(workers: WorkerPresentation[], props: Partial<WorkerListProps> = {}) {
  return render(WorkerList, { label: 'Workers', workers, ...props });
}

const statusDot = (container: Element) =>
  container.querySelector('[data-worker-standing] .cinder-status-dot')!;

// COR-3649
describe('worker removal actions', () => {
  test.each([
    ['destructive', { destructive: true }, 'button-variant-ghost-danger'],
    [
      'destructive and primary',
      { destructive: true, primary: true },
      'button-variant-ghost-danger',
    ],
    ['primary', { primary: true }, 'button-variant-primary'],
    ['neither', {}, 'button-variant-secondary'],
  ])('an action marked %s draws %s', (_, marks, variant) => {
    const { container } = list(
      [worker('wrk-1', { actions: [{ id: 'remove', label: 'Remove access', ...marks }] })],
      { onAction: () => {} },
    );

    expect(container.querySelector('button')!.classList.contains(variant)).toBe(true);
  });

  test('passes an action’s icon to its row and keeps the action’s name and effect', async () => {
    const onAction = mock();
    const { container, getByTestId } = list(
      [worker('wrk-1', { actions: [{ id: 'remove', label: 'Remove access', icon }] })],
      { onAction },
    );
    const button = container.querySelector('button')!;

    expect(getByTestId('icon').parentElement!.getAttribute('aria-hidden')).toBe('true');
    expect(button.contains(getByTestId('icon'))).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Remove access, Reports worker, wrk-1');
    await fireEvent.click(button);
    expect(onAction).toHaveBeenCalledWith('wrk-1', 'remove');
  });
});

describe('worker standing', () => {
  /** What a list of `status` Workers draws, with the status word and dot taken out. */
  function drawn(status: WorkerStatus, overrides: Record<string, unknown>) {
    const { container } = list(
      [
        worker('wrk-1', { status, ...overrides }),
        worker('wrk-2', { status, ...overrides, readOnly: true }),
        worker('wrk-3', { status, ...overrides }),
      ],
      { onAction: () => {}, onSelect: () => {}, selectedWorkerId: 'wrk-3' },
    );
    const words = [...container.querySelectorAll('[data-worker-standing] .cinder-status-dot')].map(
      (dot) => [dot.textContent.trim(), dot.getAttribute('data-cinder-status')],
    );
    for (const dot of container.querySelectorAll('.cinder-status-dot')) dot.remove();
    // Generated identifiers differ between two renders.
    const rest = container.innerHTML.replace(/(id|aria-describedby)="[^"]*"/g, '$1');
    cleanup();
    return { words, rest };
  }

  test.each(states)(
    'replaces the word and tone of a %s Worker and changes nothing else',
    (status) => {
      const plain = drawn(status, {});
      const stood = drawn(status, { standing });

      const word = ['Finishing setup', 'pending'];
      expect(stood.words).toEqual([word, word, word]);
      expect(plain.words).not.toEqual(stood.words);
      expect(stood.rest).toBe(plain.rest);
    },
  );

  test('leaves choosing and ordering to the status', async () => {
    const onSelect = mock();
    const { container } = list(
      [
        worker('wrk-1', { status: 'offline', standing: { label: 'Paired', tone: 'success' } }),
        worker('wrk-2', { standing: { label: 'Setup didn’t finish', tone: 'danger' } }),
      ],
      { onSelect },
    );

    const rows = [...container.querySelectorAll('[data-worker]')];
    expect(
      rows.map((row) => [row.getAttribute('data-worker'), row.getAttribute('data-status')]),
    ).toEqual([
      ['wrk-1', 'offline'],
      ['wrk-2', 'connected'],
    ]);
    const chooses = container.querySelectorAll('button');
    expect(chooses).toHaveLength(1);
    await fireEvent.click(chooses[0]!);
    expect(onSelect).toHaveBeenCalledWith('wrk-2');
  });

  test('draws a finished removal in a neutral tone, with no control', () => {
    const { container } = list(
      [
        worker('wrk-1', {
          status: 'revoked',
          standing: { label: 'Access removed', tone: 'neutral' },
        }),
      ],
      { onAction: () => {} },
    );

    expect(statusDot(container).textContent.trim()).toBe('Access removed');
    expect(statusDot(container).getAttribute('data-cinder-status')).toBe('neutral');
    expect(container.querySelector('button')).toBeNull();
  });

  test.each([
    ['a blank label', { label: ' \u202e ', tone: 'danger' }],
    ['a tone the dot does not know', { label: 'Paired', tone: 'constructor' }],
    ['nothing', null],
  ])('says the status when standing is %s', (_, broken) => {
    const { container } = list([worker('wrk-1', { standing: broken })]);

    expect(statusDot(container).textContent.trim()).toBe('Connected');
    expect(statusDot(container).getAttribute('data-cinder-status')).toBe('success');
  });
});
