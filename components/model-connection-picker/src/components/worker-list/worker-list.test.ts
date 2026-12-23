/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: WorkerList } = await import('./worker-list.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const drain = { id: 'drain', label: 'Drain' };

function worker(id: string, overrides: Partial<WorkerPresentation> = {}): WorkerPresentation {
  return {
    id,
    name: 'Reports worker',
    status: 'connected',
    eligibility: { kind: 'eligible' },
    location: { kind: 'own-server' },
    actions: [drain],
    ...overrides,
  } as WorkerPresentation;
}

function row(container: Element, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-worker="${id}"]`)!;
}

function button(container: Element, name: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

describe('worker capabilities', () => {
  test('tells two Workers of one name apart by identifier, in words and in control names', () => {
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [worker('wrk-1'), worker('wrk-2')],
      onAction: () => {},
      onSelect: () => {},
    });

    for (const id of ['wrk-1', 'wrk-2']) {
      expect(row(container, id).textContent).toContain(id);
      expect(row(container, id).getAttribute('aria-label')).toBe(`Reports worker, ${id}`);
      expect(button(row(container, id), `Drain, Reports worker, ${id}`)).not.toBeNull();
      expect(button(row(container, id), `Use for new work, Reports worker, ${id}`)).not.toBeNull();
    }
  });

  test('keeps a pending action on its own Worker when the list is reordered', async () => {
    const onAction = mock();
    const onSelect = mock();
    const workers = [worker('wrk-1'), worker('wrk-2')];
    const { container, rerender } = render(WorkerList, {
      label: 'Workers',
      workers,
      onAction,
      onSelect,
    });
    const held = button(container, 'Drain, Reports worker, wrk-2')!;
    const heldChoice = button(container, 'Use for new work, Reports worker, wrk-2')!;

    await rerender({ workers: workers.toReversed() });
    await fireEvent.click(held);
    await fireEvent.click(heldChoice);

    expect(onAction.mock.calls).toEqual([['wrk-2', 'drain']]);
    expect(onSelect.mock.calls).toEqual([['wrk-2']]);
  });

  test('offers new work only to a connected, eligible Worker', () => {
    const states: WorkerStatus[] = ['draining', 'offline', 'revoked', 'stale', 'unknown'];
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [
        worker('ready'),
        worker('busy', { eligibility: { kind: 'ineligible', reason: 'No capacity.' } }),
        // A host that ignores the types still cannot make these selectable.
        ...states.map((status) => worker(status, { status } as Partial<WorkerPresentation>)),
      ],
      onSelect: () => {},
    });

    const choosable = [...container.querySelectorAll('[data-worker]')]
      .filter((item) => item.textContent!.includes('Use for new work'))
      .map((item) => item.getAttribute('data-worker'));
    expect(choosable).toEqual(['ready']);
    for (const id of states) {
      expect(row(container, id).textContent).toContain('Not available for new work');
    }
    expect(row(container, 'busy').textContent).toContain('No capacity.');
  });

  test('says each state in different words, not only color', () => {
    const states: WorkerStatus[] = [
      'connected',
      'draining',
      'offline',
      'revoked',
      'stale',
      'unknown',
    ];
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: states.map((status) => worker(status, { status } as Partial<WorkerPresentation>)),
    });

    const words = states.map(
      (status) => row(container, status).querySelector('.cinder-status-dot__label')?.textContent,
    );
    expect(words).toEqual([
      'Connected',
      'Draining',
      'Offline',
      'Revoked',
      'Stale',
      'Status unknown',
    ]);
  });

  test('draws no control on a read-only or revoked row, though the host listed actions', () => {
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [
        worker('locked', { readOnly: true }),
        worker('gone', { status: 'revoked' } as Partial<WorkerPresentation>),
        worker('open'),
      ],
      onAction: () => {},
      onSelect: () => {},
    });

    for (const id of ['locked', 'gone']) {
      expect(
        row(container, id).querySelectorAll('button, a[href], input, select, [tabindex]'),
      ).toHaveLength(0);
    }
    expect(row(container, 'open').querySelectorAll('button')).toHaveLength(2);
  });

  test('keeps the chosen Worker’s button focusable and inert, after the host actions', async () => {
    const onSelect = mock();
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [worker('wrk-1')],
      selectedWorkerId: 'wrk-1',
      onAction: () => {},
      onSelect,
    });
    const [first, second] = container.querySelectorAll('button');

    await fireEvent.click(second!);

    expect(first!.textContent!.trim()).toBe('Drain');
    expect(second!.getAttribute('aria-disabled')).toBe('true');
    expect(onSelect).not.toHaveBeenCalled();
    expect(row(container, 'wrk-1').textContent).toContain('Chosen for new work');
  });

  test('tells unknown capabilities from none, and an unknown last-seen time from a time', () => {
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [
        worker('unknown-set'),
        worker('empty-set', { capabilities: [], lastSeenAt: Date.UTC(2026, 0, 2) }),
        worker('listed', { capabilities: [{ id: 'gpu', label: 'Graphics processor' }] }),
      ],
    });

    expect(row(container, 'unknown-set').textContent).toContain('Capabilities unknown');
    expect(row(container, 'unknown-set').textContent).toContain('Last seen time unknown');
    expect(row(container, 'empty-set').textContent).toContain('No capabilities');
    expect(row(container, 'empty-set').querySelector('time')).not.toBeNull();
    expect(row(container, 'listed').textContent).toContain('Graphics processor');
  });

  test('renders an untrusted name as isolated text', () => {
    const name = `<img src=x onerror=alert(1)> \u202Egnp.exe ${'long'.repeat(60)}`;
    const { container } = render(WorkerList, {
      label: 'Workers',
      workers: [worker('wrk-1', { name })],
    });

    const isolated = row(container, 'wrk-1').querySelector('.cinder-grouped-list-item__title bdi');
    expect(isolated?.textContent).toBe(name);
    expect(container.querySelector('img')).toBeNull();
    expect(row(container, 'wrk-1').getAttribute('title')).toBeNull();
  });

  test('has no prop that could carry an address, configuration or a credential', () => {
    const base = {
      id: 'wrk-1',
      name: 'Reports worker',
      status: 'offline',
      location: { kind: 'own-server' },
    } as const;
    const rejected: WorkerPresentation[] = [
      // @ts-expect-error A Worker carries no network address.
      { ...base, endpoint: 'http://10.0.0.5' },
      // @ts-expect-error A Worker carries no plugin configuration.
      { ...base, configuration: {} },
      // @ts-expect-error A Worker carries no credential.
      { ...base, token: 'secret' },
      // @ts-expect-error A location carries no address.
      { ...base, location: { kind: 'own-server', url: 'http://10.0.0.5' } },
      // @ts-expect-error A Worker that is not connected cannot be called eligible.
      { ...base, eligibility: { kind: 'eligible' } },
    ];

    // The compiler is the assertion; `typecheck` fails when any line above stops being an error.
    expect(rejected).toHaveLength(5);
  });
});
