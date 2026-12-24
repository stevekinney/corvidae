/**
 * COR-3457: Retry on the Worker task list takes a row's buttons away, and the read that follows
 * sorts the row below the tasks that are still failed. Focus stays on the row through both.
 */
import { render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import type { QueueTask } from './queue-tasks-data.ts';
import WorkerQueueTasks from './worker-queue-tasks.svelte';

const task = (id: string, status: 'failed' | 'waiting'): QueueTask => ({
  operationId: id,
  status,
  workflowId: 'run-1',
  workflowType: 'release-notes',
  activityName: `task-${id}`,
  attempt: 3,
  at: Date.UTC(2026, 9, 30, 20, 0),
  error: 'boom',
});

const failedFirst = [task('a', 'failed'), task('b', 'failed'), task('w', 'waiting')];
const sortedLast = [task('b', 'failed'), task('w', 'waiting'), task('a', 'waiting')];

/**
 * A browser blurs a focused element that is moved in the document; happy-dom leaves it focused. This
 * does what the browser does, for the two calls that move a node.
 */
let restoreDocument: () => void = () => {};

beforeEach(() => {
  const restores: (() => void)[] = [];
  for (const [prototype, name] of [
    [Node.prototype, 'insertBefore'],
    [Node.prototype, 'appendChild'],
    [Element.prototype, 'before'],
    [Element.prototype, 'after'],
    [CharacterData.prototype, 'before'],
    [CharacterData.prototype, 'after'],
  ] as const) {
    const methods = prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    const original = methods[name]!;
    methods[name] = function (this: unknown, ...args: unknown[]) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body) {
        const moved = args.some(
          (node) =>
            node instanceof Node &&
            (node instanceof DocumentFragment || node.isConnected) &&
            node.contains(focused),
        );
        if (moved) focused.blur();
      }
      return original.apply(this, args);
    };
    restores.push(() => (methods[name] = original));
  }
  restoreDocument = () => restores.forEach((restore) => restore());
});

afterEach(() => restoreDocument());

const noop = () => {};

function renderTasks(tab: 'all' | 'failed' = 'all') {
  const props = {
    queue: 'reports',
    tab,
    onTabChange: noop,
    counts: { waiting: 1, failed: 2 },
    tasks: failedFirst,
    retrying: new Set<string>(),
    retryingCount: 0,
    loading: false,
    error: null,
    onReload: noop,
    hasMore: false,
    loadingMore: false,
    onLoadMore: async () => {},
    adminGate: { disabled: false, title: undefined },
    onRetryAll: noop,
    onClearAll: noop,
    onRetry: noop,
    onClear: noop,
    onViewPayload: noop,
  };
  const view = render(WorkerQueueTasks, { props });
  const row = (id: string) => view.container.querySelector<HTMLElement>(`[data-task="${id}"]`);
  const order = () =>
    [...view.container.querySelectorAll('[data-task]')].map((item) =>
      item.getAttribute('data-task'),
    );
  async function update(next: Partial<typeof props>) {
    await view.rerender(next);
    // One turn for the list to restore focus, one for a row's own component to go before it.
    await tick();
    await tick();
  }
  function focusRetry() {
    const button = [...(row('a')?.querySelectorAll('button') ?? [])].find(
      (candidate) => candidate.textContent?.trim() === 'Retry',
    );
    button?.focus();
    expect(document.activeElement === button).toBe(true);
  }
  const rowHoldsFocus = () => document.activeElement === row('a');
  const headingHoldsFocus = () =>
    document.activeElement?.textContent?.trim() === 'Tasks on the reports queue';
  return { view, row, order, update, focusRetry, rowHoldsFocus, headingHoldsFocus };
}

describe('focus after Retry on the Worker task list', () => {
  test('stays on the row when the buttons go and the row moves afterwards', async () => {
    const { order, update, focusRetry, rowHoldsFocus } = renderTasks();
    focusRetry();

    await update({ retrying: new Set(['a']) });
    expect(rowHoldsFocus()).toBe(true);

    await update({ tasks: sortedLast, retrying: new Set<string>() });
    expect(order()).toEqual(['b', 'w', 'a']);
    expect(rowHoldsFocus()).toBe(true);
  });

  test('stays on the row when one update takes the buttons and moves the row', async () => {
    const { order, update, focusRetry, rowHoldsFocus } = renderTasks();
    focusRetry();

    await update({ tasks: sortedLast });
    expect(order()).toEqual(['b', 'w', 'a']);
    expect(rowHoldsFocus()).toBe(true);
  });

  test('stays on a button whose row only moves', async () => {
    const { order, row, update } = renderTasks();
    const retry = row('a')?.querySelector('button');
    retry?.focus();

    await update({ tasks: [failedFirst[1]!, failedFirst[2]!, failedFirst[0]!] });
    expect(order()).toEqual(['b', 'w', 'a']);
    expect(document.activeElement === retry).toBe(true);
  });

  test('is not taken back after the person has moved it elsewhere', async () => {
    const { view, update, focusRetry } = renderTasks();
    focusRetry();
    await update({ retrying: new Set(['a']) });
    const elsewhere = document.createElement('button');
    view.container.append(elsewhere);
    elsewhere.focus();

    await update({ tasks: sortedLast, retrying: new Set<string>() });
    expect(document.activeElement === elsewhere).toBe(true);
  });

  test('goes to the list when the whole row is taken out', async () => {
    const { view, update, focusRetry } = renderTasks();
    focusRetry();

    await update({ tasks: failedFirst.slice(1) });
    expect(document.activeElement === view.container.querySelector('.cinder-data-list')).toBe(true);
  });
  test('goes to the heading when the last task is cleared', async () => {
    const { update, focusRetry, headingHoldsFocus } = renderTasks();
    focusRetry();

    await update({ tasks: [] });
    expect(headingHoldsFocus()).toBe(true);
  });

  test('goes to the heading when the last failed task, put back, leaves the Failed tab', async () => {
    const { update, focusRetry, rowHoldsFocus, headingHoldsFocus } = renderTasks('failed');
    await update({ tasks: [task('a', 'failed')] });
    focusRetry();
    await update({ retrying: new Set(['a']) });
    expect(rowHoldsFocus()).toBe(true);

    await update({ tasks: [], retrying: new Set<string>() });
    expect(headingHoldsFocus()).toBe(true);
  });

  test('goes to the heading when Clear all empties the list under its own button', async () => {
    const { view, update, headingHoldsFocus } = renderTasks('failed');
    const clearAll = [...view.container.querySelectorAll('button')].find((button) =>
      button.textContent?.trim().startsWith('Clear all'),
    );
    clearAll?.focus();
    expect(document.activeElement === clearAll).toBe(true);

    await update({ tasks: [], counts: { waiting: 1, failed: 0 } });
    expect(headingHoldsFocus()).toBe(true);
  });
});
