/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import type { WorkerListProps, WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: WorkerList } = await import('./worker-list.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const drain = { id: 'drain', label: 'Drain' };
const forget = { id: 'forget', label: 'Forget' };
const states: WorkerStatus[] = ['connected', 'draining', 'offline', 'revoked', 'stale', 'unknown'];

// Overrides are untyped so a test can hand the component what a careless host might.
function worker(id: string, overrides: Record<string, unknown> = {}): WorkerPresentation {
  return {
    id,
    name: 'Reports worker',
    status: 'connected',
    eligibility: { kind: 'eligible' },
    location: { kind: 'own-server' },
    actions: [drain],
    ...overrides,
  };
}

function list(workers: WorkerPresentation[], props: Partial<WorkerListProps> = {}) {
  return render(WorkerList, { label: 'Workers', workers, ...props });
}

function row(container: Element, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-worker="${id}"]`)!;
}

function button(container: Element, name: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

function line(container: Element, id: string, kind: string): string | undefined {
  return row(container, id)
    .querySelector(`[data-worker-${kind}]`)
    ?.textContent.replace(/\s+/g, ' ')
    .trim();
}

/** What Enter or Space on the focused element does: a button is clicked, anything else is not. */
async function press(key: 'Enter' | ' '): Promise<void> {
  const focused = document.activeElement as HTMLElement;
  await fireEvent.keyDown(focused, { key });
  if (focused instanceof HTMLButtonElement) await fireEvent.click(focused);
}

describe('worker capabilities', () => {
  test('tells two Workers of one name apart by identifier, in words and in control names', () => {
    const { container } = list(
      [
        worker('wrk-1'),
        worker('wrk-2', { name: '  reports WORKER ' }),
        worker('wrk-3', { name: 'Solo' }),
      ],
      { onAction: () => {}, onSelect: () => {} },
    );

    for (const id of ['wrk-1', 'wrk-2']) {
      expect(line(container, id, 'identifier')).toBe(id);
      expect(
        button(
          row(container, id),
          `Drain, ${id === 'wrk-1' ? 'Reports worker' : 'reports WORKER'}, ${id}`,
        ),
      ).not.toBeNull();
    }
    expect(line(container, 'wrk-3', 'identifier')).toBeUndefined();
    expect(row(container, 'wrk-3').getAttribute('aria-label')).toBe('Solo, wrk-3');
    expect(button(container, 'Drain, Solo, wrk-3')).not.toBeNull();
    expect(button(container, 'Use for new work, Solo, wrk-3')).not.toBeNull();
  });

  test('shows the identifiers once a rename makes two names equal', async () => {
    const { container, rerender } = list([worker('wrk-1'), worker('wrk-2', { name: 'Other' })]);
    expect(line(container, 'wrk-1', 'identifier')).toBeUndefined();

    await rerender({ workers: [worker('wrk-1'), worker('wrk-2')] });

    expect(line(container, 'wrk-1', 'identifier')).toBe('wrk-1');
    expect(line(container, 'wrk-2', 'identifier')).toBe('wrk-2');
  });

  test('keeps a pending action on its own Worker when the list is reordered', async () => {
    const onAction = mock();
    const onSelect = mock();
    const workers = [worker('wrk-1'), worker('wrk-2')];
    const { container, rerender } = list(workers, { onAction, onSelect });
    const held = button(container, 'Drain, Reports worker, wrk-2')!;
    const heldChoice = button(container, 'Use for new work, Reports worker, wrk-2')!;

    await rerender({ workers: workers.toReversed() });
    await fireEvent.click(held);
    await fireEvent.click(heldChoice);

    expect(onAction.mock.calls).toEqual([['wrk-2', 'drain']]);
    expect(onSelect.mock.calls).toEqual([['wrk-2']]);
  });

  test.each(states)(
    'offers new work from a %s Worker only when connected and eligible',
    (status) => {
      const { container } = list(
        [
          worker('eligible', { status }),
          worker('silent', { status, eligibility: undefined }),
          worker('ineligible', {
            status,
            eligibility: { kind: 'ineligible', reason: 'No capacity' },
          }),
        ],
        { onSelect: () => {} },
      );

      const choosable = [...container.querySelectorAll('button')].map((control) =>
        control.closest('[data-worker]')!.getAttribute('data-worker'),
      );
      expect(choosable).toEqual(status === 'connected' ? ['eligible'] : []);
      expect(line(container, 'ineligible', 'standing')).toContain('No capacity');
    },
  );

  test('says each state and what it means for new work, never twice', () => {
    const { container } = list(states.map((status) => worker(status, { status })));

    expect(states.map((status) => line(container, status, 'standing'))).toEqual([
      'Connected Available for new work',
      'Draining Finishing its current work',
      'Disconnected Not available for new work',
      'Access removed Not available for new work',
      'No recent signal Not available for new work',
      'Status unknown Not available for new work',
    ]);
  });

  test.each(['paused', 'constructor'])(
    'treats the status %s as unknown, dot included',
    (status) => {
      const { container } = list([
        worker('odd', { status }),
        worker('unknown', { status: 'unknown' }),
      ]);
      const dot = (id: string) =>
        row(container, id).querySelector('.cinder-status-dot')!.getAttribute('data-cinder-status');

      expect(row(container, 'odd').getAttribute('data-status')).toBe('unknown');
      expect(line(container, 'odd', 'standing')).toBe(line(container, 'unknown', 'standing'));
      expect(dot('odd')).toBe(dot('unknown'));
    },
  );

  test('draws no control on a read-only or revoked row, though the host listed actions', () => {
    const { container } = list(
      [worker('locked', { readOnly: true }), worker('gone', { status: 'revoked' }), worker('open')],
      { onAction: () => {}, onSelect: () => {}, selectedWorkerId: 'locked' },
    );

    for (const id of ['locked', 'gone']) {
      expect(
        row(container, id).querySelectorAll('button, a[href], input, select, [tabindex]'),
      ).toHaveLength(0);
    }
    expect(row(container, 'open').querySelectorAll('button')).toHaveLength(2);
  });

  test('keeps buttons apart however the host names its actions', async () => {
    const fired: string[] = [];
    const { container } = list(
      [
        worker('wrk-1', {
          actions: [drain, drain, { id: 'choose', label: 'Pick' }, { id: '0', label: 'Zero' }],
        }),
      ],
      {
        onAction: (_, actionId) => fired.push(`action ${actionId}`),
        onSelect: () => fired.push('select'),
      },
    );

    for (const control of container.querySelectorAll('button')) await fireEvent.click(control);

    expect(fired).toEqual(['action drain', 'action drain', 'action choose', 'action 0', 'select']);
  });

  test('draws only the controls the host listens for', () => {
    const labels = (container: Element) =>
      [...container.querySelectorAll('button')].map((control) => control.textContent.trim());

    expect(labels(list([worker('a')], { onAction: () => {} }).container)).toEqual(['Drain']);
    expect(labels(list([worker('a')], { onSelect: () => {} }).container)).toEqual([
      'Use for new work',
    ]);
    expect(labels(list([worker('a')], { selectedWorkerId: 'a' }).container)).toEqual([]);
  });

  test('disables an action the host gave a reason for, and writes the reason once', async () => {
    const onAction = mock();
    const { container } = list(
      [
        worker('wrk-1', {
          actions: [
            { ...drain, disabledReason: 'Your plan is paused' },
            { ...forget, disabledReason: 'Your plan is paused' },
            { id: 'restart', label: 'Restart', disabledReason: '' },
          ],
        }),
      ],
      { onAction },
    );
    const controls = [...container.querySelectorAll('button')];

    for (const control of controls) await fireEvent.click(control);

    expect(onAction).not.toHaveBeenCalled();
    expect(controls.map((control) => control.getAttribute('aria-disabled'))).toEqual([
      'true',
      'true',
      'true',
    ]);
    expect(
      [...container.querySelectorAll('[data-worker-disabled-reason]')].map((note) =>
        note.textContent.trim(),
      ),
    ).toEqual(['Your plan is paused', 'Not available right now']);
    expect(
      controls.map(
        (control) =>
          container.querySelector(`#${control.getAttribute('aria-describedby')}`)?.textContent,
      ),
    ).toEqual(['Your plan is paused', 'Your plan is paused', 'Not available right now']);
  });

  test('keeps the chosen Worker’s button focusable and inert, even once it is ineligible', async () => {
    const onSelect = mock();
    const { container, rerender } = list([worker('wrk-1')], { onSelect });
    const choice = button(container, 'Use for new work, Reports worker, wrk-1')!;
    choice.focus();

    await rerender({
      selectedWorkerId: 'wrk-1',
      workers: [worker('wrk-1', { status: 'draining' })],
    });
    await fireEvent.click(choice);

    expect(document.activeElement).toBe(choice);
    expect(choice.textContent.trim()).toBe('Chosen');
    expect(choice.getAttribute('aria-disabled')).toBe('true');
    expect(onSelect).not.toHaveBeenCalled();
    expect(row(container, 'wrk-1').getAttribute('aria-current')).toBe('true');
  });

  test.each([
    ['an action arrives before the focused choice', [], 'Use for new work', { actions: [forget] }],
    ['the focused action is replaced', [drain], 'Drain', { actions: [forget] }],
    ['the focused action goes', [drain], 'Drain', { actions: [] }],
    ['the focused action goes and one remains', [drain, forget], 'Drain', { actions: [forget] }],
    ['an action arrives before the focused one', [forget], 'Forget', { actions: [drain, forget] }],
    ['the viewer loses write access', [drain], 'Drain', { readOnly: true }],
  ] as const)('when %s, no other action fires', async (_, before, held, after) => {
    const fired: string[] = [];
    const { container, rerender } = list([worker('wrk-1', { actions: before })], {
      onAction: (__, actionId) => fired.push(actionId),
      onSelect: () => fired.push('choose'),
    });
    const control = button(container, `${held}, Reports worker, wrk-1`)!;
    control.focus();

    await rerender({ workers: [worker('wrk-1', { actions: before, ...after })] });
    await tick();
    const stayed = control.isConnected;
    await press('Enter');
    await press(' ');

    expect(document.activeElement).toBe(stayed ? control : row(container, 'wrk-1'));
    const own = held === 'Use for new work' ? 'choose' : held.toLowerCase();
    expect(fired).toEqual(stayed ? [own, own] : []);
  });

  test('moves focus to the list when the row that held it goes away', async () => {
    const { container, rerender } = list([worker('wrk-1'), worker('wrk-2')], {
      onAction: () => {},
    });
    button(container, 'Drain, Reports worker, wrk-1')!.focus();

    await rerender({ workers: [worker('wrk-2')] });
    await tick();
    expect(document.activeElement).toBe(container.querySelector('ul'));

    button(container, 'Drain, Reports worker, wrk-2')!.focus();
    await rerender({ workers: [] });
    await tick();
    expect(document.activeElement).toBe(container.querySelector('.worker-list'));
  });

  test('says there are no Workers, with the host’s description and action', async () => {
    const onclick = mock();
    const { container } = list([], {
      emptyDescription: 'Start a worker to see it here',
      emptyAction: { label: 'Add a worker', onclick },
    });

    await fireEvent.click(container.querySelector('button')!);

    expect(container.querySelector('ul')).toBeNull();
    expect(container.textContent).toContain('No workers connected');
    expect(container.textContent).toContain('Start a worker to see it here');
    expect(onclick).toHaveBeenCalledTimes(1);
  });

  test('tells a time, a missing time and an impossible one apart', () => {
    const { container } = list([
      worker('seen', { lastSeenAt: Date.UTC(2026, 0, 2) }),
      worker('never'),
      worker('huge', { lastSeenAt: 1e20 }),
      worker('text', { lastSeenAt: '2026-01-01' }),
      worker('null', { lastSeenAt: null }),
    ]);

    expect(row(container, 'seen').querySelector('time')).not.toBeNull();
    expect(line(container, 'never', 'place')).toBe('Runs on your server Never seen');
    for (const id of ['huge', 'text', 'null']) {
      expect(line(container, id, 'place')).toBe('Runs on your server Last seen time unknown');
    }
  });

  test('says capabilities are unknown only of a connected Worker', () => {
    const { container } = list([
      worker('connected'),
      worker('offline', { status: 'offline' }),
      worker('null-set', { capabilities: null }),
      worker('empty-set', { capabilities: [] }),
      worker('repeated', {
        capabilities: [
          { id: 'gpu', label: 'Graphics processor' },
          { id: 'gpu', label: 'Disk' },
          { id: 'blank', label: '' },
        ],
      }),
    ]);

    expect(line(container, 'connected', 'capabilities')).toBe('Capabilities unknown');
    expect(line(container, 'offline', 'capabilities')).toBeUndefined();
    expect(line(container, 'null-set', 'capabilities')).toBe('Capabilities unknown');
    expect(line(container, 'empty-set', 'capabilities')).toBe('No capabilities');
    expect(line(container, 'repeated', 'capabilities')).toBe(
      'Capabilities: Graphics processor, Disk',
    );
  });

  test('neither throws nor leaves a dangling separator on incomplete values', () => {
    const { container } = list(
      [
        worker('bare', {
          eligibility: undefined,
          location: undefined,
          actions: null,
        }),
        worker('blank', {
          status: 'offline',
          eligibility: { kind: 'ineligible', reason: '  ' },
          location: { kind: 'own-server', label: '' },
        }),
      ],
      { onAction: () => {}, onSelect: () => {} },
    );

    expect(line(container, 'bare', 'standing')).toBe('Connected Not available for new work');
    expect(line(container, 'bare', 'place')).toBe('Location unknown Never seen');
    expect(line(container, 'blank', 'standing')).toBe('Disconnected Not available for new work');
    expect(line(container, 'blank', 'place')).toBe('Runs on your server Never seen');

    const unnamed = list([worker('nameless', { name: '' })]).container;
    expect(row(unnamed, 'nameless').getAttribute('aria-label')).toBe('nameless');
    expect(line(unnamed, 'nameless', 'identifier')).toBe('nameless');
  });

  test('isolates every untrusted string, and strips direction controls where it cannot', () => {
    const hostile = `<img src=x onerror=alert(1)> \u202Egnp.exe`;
    const { container } = list(
      [
        worker(hostile, {
          name: hostile,
          eligibility: { kind: 'ineligible', reason: hostile },
          location: { kind: 'own-server', label: hostile },
          capabilities: [{ id: 'c', label: hostile }],
          actions: [{ id: 'x', label: hostile, disabledReason: hostile }],
        }),
        worker('twin', { name: hostile }),
      ],
      { label: hostile, onAction: () => {} },
    );
    const first = container.querySelector('[data-worker]')!;

    for (const place of [
      '.worker-list__name bdi',
      '[data-worker-identifier] bdi',
      '[data-worker-standing] bdi',
      '[data-worker-place] bdi',
      '[data-worker-capabilities] bdi',
    ]) {
      expect(first.querySelector(place)?.textContent).toBe(hostile);
    }
    // The disabled reason is one string with the button's description, so it is stripped.
    expect(first.querySelector('[data-worker-disabled-reason] bdi')?.textContent).toBe(
      hostile.replace('\u202E', ''),
    );
    expect(container.querySelector('img')).toBeNull();
    for (const element of container.querySelectorAll('[aria-label], [title]')) {
      expect(`${element.getAttribute('aria-label')}${element.getAttribute('title')}`).not.toContain(
        '\u202E',
      );
    }
    expect(first.querySelector('button')!.getAttribute('aria-describedby')).not.toBeNull();
    expect(first.querySelector('.cinder-sr-only')!.textContent).not.toContain('\u202E');
    expect(first.getAttribute('title')).toBeNull();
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
    ];

    // The compiler is the assertion; `typecheck` fails when any line above stops being an error.
    expect(rejected).toHaveLength(4);
  });
});
