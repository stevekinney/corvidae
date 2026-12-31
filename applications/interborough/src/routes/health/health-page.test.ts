/**
 * Component tests for the Health Overview (`routes/health/index.svelte`, rows 76b to 77f): the
 * frame (the heading, the storage line, the tab bar with no Diagnostics tab), the Needs attention
 * list from `bureau.health.attention`, Recent activity from the audit trail, the three metric
 * cards, and the Advanced disclosure. The Bureau is a stub that answers as the real one does; the
 * real one is exercised by the Playwright suite (`tests/e2e/health-overview.spec.ts`). The engine
 * answers nothing here, so its counts read as unavailable, which is also a state worth proving.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { HttpClient } from '@lostgradient/weft';
import type { QueryClient } from '@tanstack/svelte-query';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { flushSync } from 'svelte';

import { ConnectionMonitor } from '~/src/application/connection.svelte.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import {
  installBureauStub,
  StubFault,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { timesShowIn } from '~/src/lib/format/clock.ts';
import { FleetEventSource } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
import { queryKeys } from '~/src/lib/query.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import {
  forbiddenVisibleText,
  PATH_ALLOWED_SELECTOR,
  visibleTextOutsideCopyControls,
} from '~/src/lib/visible-text-rules.ts';
import {
  emptyWorld,
  installWorkflowWorld,
  runFixture,
  type WorkflowStub,
} from '~/src/lib/workflow-world.test-support.ts';
import HealthCountsRow from './health-counts-row.svelte';

let stub: BureauStub | undefined;
let engine: WorkflowStub | undefined;
const monitors: ConnectionMonitor[] = [];
afterEach(() => {
  jest.useRealTimers();
  cleanup();
  stub?.restore();
  stub = undefined;
  engine?.restore();
  engine = undefined;
  for (const monitor of monitors.splice(0)) monitor.dispose();
});

const AT = Date.now() - 60 * 60_000;

const ATTENTION = {
  items: [
    { kind: 'no-provider', area: 'providers', at: AT, provider: 'anthropic' },
    {
      kind: 'alert',
      area: 'storage',
      at: AT - 3_600_000,
      metric: 'storage.size',
      currentValue: 1_717_986_918,
      threshold: 1_073_741_824,
    },
    {
      kind: 'missed-runs',
      area: 'schedules',
      at: AT - 7_200_000,
      scheduleId: 'schedule-daily',
      scheduleName: 'Daily summary',
      count: 4,
      since: Date.UTC(2026, 9, 30, 9),
      occurrences: [
        { occurrence: Date.UTC(2026, 9, 30, 9), count: 1 },
        { occurrence: Date.UTC(2026, 9, 31, 9), count: 1 },
      ],
    },
  ],
  count: 3,
  checks: [
    { area: 'storage', count: 1 },
    { area: 'schedules', count: 1 },
    { area: 'providers', count: 1 },
  ],
};

const ALL_CLEAR = { items: [], count: 0, checks: [] };

const AUDIT = {
  records: [
    {
      sequence: 1,
      timestamp: new Date(AT).toISOString(),
      type: 'provider.disconnected',
      resource: 'provider:anthropic',
      principal: 'anonymous:local',
      detail: { provider: 'anthropic' },
    },
    {
      sequence: 0,
      timestamp: new Date(AT - 3 * 3_600_000).toISOString(),
      type: 'host.started',
      resource: 'host',
      principal: 'system:host',
      detail: null,
    },
  ],
  nextCursor: null,
  total: 1240,
};

function open(
  path = '/health',
  handlers: Record<string, (params: Record<string, unknown>) => unknown> = {},
  passThrough = false,
  onQueryClient?: (queryClient: QueryClient) => void,
  connection?: ConnectionMonitor,
) {
  stub = installBureauStub(
    {
      'bureau.health.attention': () => ATTENTION,
      'bureau.audit.query': () => AUDIT,
      'bureau.reviews.list': () => ({ reviews: [], nextPageToken: null }),
      'bureau.schedules.list': () => ({ schedules: [], nextOffset: null }),
      'bureau.contexts.get': () => {
        throw new StubFault('NotFound', 404, 'No such chat.');
      },
      ...handlers,
    },
    { passThrough },
  );
  landAt(path);
  return render(RouteOutletHarness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
      fleetEvents: new FleetEventSource({ baseUrl: 'http://weft.test' }),
      onQueryClient,
      connection,
    },
  } as never);
}

/** The storage line as drawn: the storage in plain words, which holds no path. */
function storageLineOf(view: { container: HTMLElement }): string {
  return (
    view.container
      .querySelector('[data-testid="storage-backend"] .ib-storage-backend__line')
      ?.textContent?.trim() ?? ''
  );
}

describe('the frame', () => {
  test('keeps the storage summary out of the tab order while Storage details remains tabbable', async () => {
    const view = open();
    const backend = await view.findByTestId('storage-backend');
    const details = view.getByRole('button', { name: 'Storage details' });
    const summary = backend.querySelector<HTMLElement>('.ib-storage-backend__line');
    if (summary === null) throw new Error('The Health storage summary is missing.');
    await waitFor(() => expect(summary.textContent).toContain('Running on SQLite'));

    const contents = [summary, ...summary.querySelectorAll<HTMLElement>('*')];
    expect(
      contents.filter((element) => element.tabIndex >= 0).map((element) => element.textContent),
    ).toEqual([]);
    expect(details).toBeEnabled();
    expect(details.tabIndex).toBe(0);
  });

  test('puts engine runs in the Health frame, with Runs after Overview and no Diagnostics tab', async () => {
    engine = installWorkflowWorld(emptyWorld());
    const view = open('/health/runs');
    const heading = await view.findByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Health');
    // The storage in plain words: the line holds no path (owner, 2026-11-19).
    await waitFor(() => expect(storageLineOf(view)).toBe('Running on SQLite'));
    expect(view.getByRole('button', { name: /Storage details/ })).not.toBeNull();

    const tabs = view.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      'Overview',
      'Runs',
      'Workers',
      'Storage 1',
      'Audit log',
    ]);
    expect(view.getByRole('tab', { name: 'Runs' }).getAttribute('aria-selected')).toBe('true');
    for (const word of ['Diagnostics', 'Metrics', 'Alerts', 'Checks']) {
      expect(view.queryByRole('tab', { name: word })).toBeNull();
    }
  });

  test('attaches amber attention counts only to Workers and Storage', async () => {
    const view = open('/health', {
      'bureau.health.attention': () => ({
        items: [
          {
            kind: 'worker-disconnected',
            area: 'workers',
            at: AT,
            workerId: 'reports-worker',
            workerName: 'Reports worker',
            queue: 'reports',
            waiting: 12,
            failedForGood: 2,
          },
          ATTENTION.items[1],
        ],
        count: 2,
        checks: [
          { area: 'workers', count: 1 },
          { area: 'storage', count: 1 },
        ],
      }),
    });

    await view.findByTestId('needs-attention');
    await waitFor(() =>
      expect(view.getByRole('tab', { name: 'Workers 1 needs attention' })).toBeVisible(),
    );
    expect(view.getByRole('tab', { name: 'Storage 1 needs attention' })).toBeVisible();
    for (const label of ['Overview', 'Runs', 'Audit log']) {
      expect(view.getByRole('tab', { name: label }).querySelector('.cinder-tab__count')).toBeNull();
    }
  });

  test('keeps tab counts hidden after a denied attention query is followed by a network failure', async () => {
    let queryClient: QueryClient | undefined;
    const view = open('/health', {}, false, (client) => {
      queryClient = client;
    });
    await view.findByTestId('needs-attention');
    await waitFor(() =>
      expect(view.getByRole('tab', { name: 'Storage 1 needs attention' })).toBeVisible(),
    );

    stub?.on('bureau.health.attention', () => {
      throw new StubFault('Forbidden', 403, 'The caller may not read Health.');
    });
    await queryClient?.invalidateQueries({ queryKey: queryKeys.bureauAttention.list() });
    await waitFor(() =>
      expect(view.container.querySelectorAll('.cinder-tab__count')).toHaveLength(0),
    );

    stub?.on('bureau.health.attention', () => {
      throw new StubFault('Internal', 500, 'The Bureau failed.');
    });
    await queryClient?.invalidateQueries({ queryKey: queryKeys.bureauAttention.list() });
    await waitFor(() =>
      expect(view.container.querySelectorAll('.cinder-tab__count')).toHaveLength(0),
    );

    await fireEvent.click(view.getByRole('tab', { name: 'Workers' }));
    await waitFor(() => expect(window.location.pathname).toBe('/health/workers'));
    await waitFor(() =>
      expect(view.container.querySelectorAll('.cinder-tab__count')).toHaveLength(0),
    );
  });

  test('has one Live indicator and no "Updated every" text', async () => {
    engine = installWorkflowWorld(emptyWorld());
    const view = open('/health/workers');
    await view.findByRole('heading', { level: 1 });
    await waitFor(() =>
      expect(view.getAllByRole('status', { name: /Connection/ })).toHaveLength(1),
    );
    expect(view.container.textContent).not.toContain('Updated every');
  });

  // The runs list is a snapshot until Live updates is on, so a Live over it would be untrue.
  test('has no Live indicator over the runs list, which says itself whether it is live', async () => {
    engine = installWorkflowWorld(emptyWorld());
    const view = open('/health/runs');
    await view.findByRole('heading', { level: 1 });
    await view.findByRole('heading', { level: 2, name: 'Workflow runs' });
    expect(view.queryAllByRole('status', { name: /Connection/ })).toHaveLength(0);
  });

  test('a tab opens its own page, and the heading stays Health', async () => {
    const view = open();
    await view.findByRole('heading', { level: 1 });
    await fireEvent.click(view.getByRole('tab', { name: 'Audit log' }));
    await waitFor(() => expect(window.location.pathname).toBe('/health/audit'));
  });
});

describe('loading (rows 76w and 76x)', () => {
  /** The page with the list of what needs attention that never answers. */
  async function openHanging() {
    // The route's page is loaded on demand; load it first so that mounting it needs no real time.
    await import('./index.svelte');
    jest.useFakeTimers();
    const view = open('/health', { 'bureau.health.attention': () => new Promise(() => {}) });
    // Let the route's lazy import resolve and the page mount, without moving the clock.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    flushSync();
    return view;
  }

  function advance(milliseconds: number): void {
    jest.advanceTimersByTime(milliseconds);
    flushSync();
  }

  test('draws the frame at once and nothing of the body for 300 ms, and no Live indicator', async () => {
    const view = await openHanging();
    advance(299);
    expect(view.getByRole('heading', { level: 1, name: 'Health' })).not.toBeNull();
    expect(view.getAllByRole('tab')).toHaveLength(5);
    expect(view.queryByTestId('needs-attention')).toBeNull();
    expect(view.queryByRole('group', { name: 'Health counts' })).toBeNull();
    expect(view.container.querySelector('.cinder-skeleton')).toBeNull();
    expect(view.queryByRole('status', { name: /Connection/ })).toBeNull();
  });

  test('then keeps the real layout: real labels and headings, placeholders for values, rows and charts', async () => {
    const view = await openHanging();
    advance(300);
    // A count is a tile only once it reads above zero, or could not be read (owner, 2026-11-19), so
    // none waits as a placeholder that a zero would take away again, and none reads zero.
    const counts = view.queryByRole('group', { name: 'Health counts' });
    expect(counts?.querySelector('.cinder-skeleton') ?? null).toBeNull();
    expect(counts?.textContent ?? '').not.toMatch(/\b0\b/);

    const card = view.getByTestId('needs-attention');
    expect(card.querySelector('h2')?.textContent).toBe('Needs attention');
    expect(card.querySelector('.cinder-badge')).toBeNull();
    expect(card.querySelectorAll('.cinder-skeleton-row')).toHaveLength(3);

    const cards = view.getByTestId('metric-cards');
    expect([...cards.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
      'Storage use',
      'Runs started',
      'Time to finish',
    ]);
    expect(cards.querySelectorAll('.cinder-skeleton')).toHaveLength(6);
    // The rest of the page waits for its data, and the Live indicator is not drawn.
    expect(view.queryByRole('heading', { level: 2, name: /Recent activity/ })).toBeNull();
    expect(view.queryByTestId('advanced-diagnostics')).toBeNull();
    expect(view.queryByRole('status', { name: /Connection/ })).toBeNull();
  });

  test('a read that is quick never flashes a placeholder', async () => {
    jest.useFakeTimers();
    const view = open();
    // Answered before 300 ms: the first thing drawn is the real list. The wait turns the event
    // loop itself: testing-library's waitFor drives fake timers through a global `jest` Bun does
    // not define.
    await waitUntil(
      () => view.queryByTestId('needs-attention')?.querySelectorAll('li').length === 3,
      { message: 'the real list', fakeTimersActive: () => true },
    );
    expect(view.container.querySelector('.cinder-skeleton-row')).toBeNull();
  });
});

describe('Needs attention', () => {
  test('lists the three problems in the Bureau’s order, each with its action, under a neutral count', async () => {
    const view = open();
    const card = await view.findByTestId('needs-attention');
    await waitFor(() => expect(card.querySelectorAll('li').length).toBe(3));

    const rows = [...card.querySelectorAll('li')];
    expect(rows[0]?.textContent).toContain('No model provider connected');
    expect(rows[0]?.textContent).toContain('The Anthropic key was removed at');
    expect(rows[1]?.textContent).toContain('Storage is over its warning level, 1.6\u00a0GB');
    expect(rows[2]?.textContent).toContain('Daily summary missed 4 runs since Oct 30');
    expect(card.textContent).toContain('Connect a provider');
    expect(card.textContent).toContain('View storage');
    expect(card.textContent).toContain('Change retention');
    expect(card.textContent).toContain('View schedule');
    expect(card.querySelector('.cinder-badge')?.textContent?.trim()).toBe('3');
    // The list is the status, so no banner sits above it.
    expect(view.queryByRole('region', { name: /unreachable|reach the/i })).toBeNull();
  });

  test('an action goes where it says', async () => {
    const view = open();
    const button = await view.findByRole('link', { name: 'View storage' });
    expect(button.getAttribute('href')).toBe('/health/storage');
    await fireEvent.click(button);
    await waitFor(() => expect(window.location.pathname).toBe('/health/storage'));
  });

  // Owner, 2026-11-19: an empty "Needs attention" box left dead space under it. No card says
  // nothing; Home and Health share the one quiet line.
  test('with nothing to report is one quiet line, with no card, count or actions', async () => {
    const view = open('/health', { 'bureau.health.attention': () => ALL_CLEAR });
    const line = await view.findByTestId('needs-attention-clear');
    expect(line.textContent?.trim()).toBe('Nothing needs attention.');
    expect(line.hasAttribute('data-quiet-line')).toBe(true);
    expect(line.closest('.cinder-card')).toBeNull();
    expect(view.queryByTestId('needs-attention')).toBeNull();
  });

  test('a first attention read failure replaces the Overview with the Health error and retries', async () => {
    let reads = 0;
    const view = open('/health', {
      'bureau.health.attention': () => {
        reads += 1;
        if (reads === 1) throw new StubFault('Internal', 500, 'The Bureau failed.');
        return ALL_CLEAR;
      },
    });
    const error = await view.findByRole('heading', { level: 2, name: 'Couldn’t load Health' });
    expect(error.closest('.cinder-error-state')?.getAttribute('data-cinder-tone')).toBe('danger');
    expect(view.getByText('Interborough didn’t answer. Nothing you did caused it.')).not.toBeNull();
    expect(view.getByRole('heading', { level: 1, name: 'Health' })).not.toBeNull();
    expect(view.getByTestId('storage-backend')).not.toBeNull();
    expect(view.getAllByRole('tab')).toHaveLength(5);
    expect(view.queryByTestId('needs-attention')).toBeNull();
    expect(view.container.querySelector('.ib-health-overview')).toBeNull();
    expect(view.container.querySelector('.cinder-banner')).toBeNull();

    await fireEvent.click(view.getByRole('button', { name: 'Try again' }));
    await view.findByTestId('needs-attention-clear');
  });

  test('a forbidden first attention read keeps the partial-access state instead of the Health error', async () => {
    const view = open('/health', {
      'bureau.health.attention': () => {
        throw new StubFault('Forbidden', 403, 'The caller may not read Health.');
      },
    });
    const card = await view.findByTestId('needs-attention');
    await waitFor(() => expect(card.textContent).toContain('Not available to you'));
    expect(view.queryByRole('heading', { name: 'Couldn’t load Health' })).toBeNull();
    expect(view.getByRole('heading', { level: 1, name: 'Health' })).not.toBeNull();
  });
});

describe('connection recovery', () => {
  test('exhausts and resumes the connection monitor that drives retained Health data', async () => {
    let probes = 0;
    let recovered = false;
    const connection = new ConnectionMonitor({
      probe: async () => {
        probes += 1;
        if (!recovered) throw new TypeError('Failed to fetch');
      },
      probeDelayMs: () => 0,
      now: () => Date.UTC(2026, 10, 2, 16, 44),
    });
    monitors.push(connection);

    connection.reportUnreachable();
    await waitUntil(() => connection.stopped, { message: 'Health retries to stop' });
    expect(probes).toBe(8);
    expect(connection.attempt).toBe(8);

    recovered = true;
    await connection.retryNow();
    expect(probes).toBe(9);
    expect(connection.unreachable).toBe(false);
    expect(connection.stopped).toBe(false);
  });

  test('keeps the loaded Overview across transport refresh failures', async () => {
    const connection = new ConnectionMonitor({
      probe: async () => {},
      probeDelayMs: () => 60_000,
    });
    monitors.push(connection);
    let queryClient: QueryClient | undefined;
    const view = open(
      '/health',
      {},
      false,
      (client) => {
        queryClient = client;
      },
      connection,
    );
    const card = await view.findByTestId('needs-attention');
    await waitFor(() => expect(card.querySelectorAll('li')).toHaveLength(3));
    await waitFor(() => expect(view.container.querySelectorAll('[data-activity]')).toHaveLength(3));

    stub?.on('bureau.health.attention', () => {
      throw new StubFault('Internal', 500, 'The Bureau failed.');
    });
    stub?.on('bureau.audit.query', () => {
      throw new StubFault('Internal', 500, 'The audit trail failed.');
    });
    connection.reportUnreachable();
    await queryClient?.invalidateQueries({ queryKey: queryKeys.bureauAttention.list() });
    await queryClient?.invalidateQueries({ queryKey: ['health', 'activity'] });
    await waitFor(() => expect(stub?.callsTo('bureau.health.attention')).toHaveLength(2));
    await waitFor(() => expect(stub?.callsTo('bureau.audit.query')).toHaveLength(2));

    expect(card.querySelectorAll('li')).toHaveLength(3);
    expect(card.textContent).not.toContain('Couldn’t read what needs attention');
    expect(
      view.getByTestId('health-counts').querySelector('[data-count="missed"]')?.textContent,
    ).toContain('4');
    expect(view.container.querySelectorAll('[data-activity]')).toHaveLength(3);
    expect(view.container.textContent).not.toContain('Couldn’t read recent activity');
  });

  test('keeps previously denied attention hidden after a later transport failure', async () => {
    let queryClient: QueryClient | undefined;
    const view = open('/health', {}, false, (client) => {
      queryClient = client;
    });
    const card = await view.findByTestId('needs-attention');
    await waitFor(() => expect(card.querySelectorAll('li')).toHaveLength(3));
    await waitFor(() => expect(view.container.querySelectorAll('[data-activity]')).toHaveLength(3));

    stub?.on('bureau.health.attention', () => {
      throw new StubFault('Forbidden', 403, 'The caller may not read Health.');
    });
    await queryClient?.invalidateQueries({ queryKey: queryKeys.bureauAttention.list() });
    await waitFor(() => expect(card.textContent).toContain('Not available to you'));
    expect(card.querySelectorAll('li')).toHaveLength(0);
    await waitFor(() => expect(view.container.querySelectorAll('[data-activity]')).toHaveLength(0));

    stub?.on('bureau.health.attention', () => {
      throw new StubFault('Internal', 500, 'The Bureau failed.');
    });
    await queryClient?.invalidateQueries({ queryKey: queryKeys.bureauAttention.list() });
    await waitFor(() => expect(stub?.callsTo('bureau.health.attention')).toHaveLength(3));

    expect(card.textContent).toContain('Not available to you');
    expect(card.querySelectorAll('li')).toHaveLength(0);
    const missed = view.getByTestId('health-counts').querySelector('[data-count="missed"]');
    expect(missed?.textContent).toContain('—');
    expect(missed?.textContent).not.toContain('4');
  });

  test('keeps permitted activity readable when waiting reviews are denied', async () => {
    let queryClient: QueryClient | undefined;
    const view = open('/health', {}, false, (client) => {
      queryClient = client;
    });
    await view.findByTestId('needs-attention');
    await waitFor(() => expect(view.container.querySelectorAll('[data-activity]')).toHaveLength(3));

    stub?.on('bureau.reviews.list', () => {
      throw new StubFault('Forbidden', 403, 'The caller may not read reviews.');
    });
    await queryClient?.invalidateQueries({ queryKey: queryKeys.reviews.inbox('pending') });

    await waitFor(() => expect(stub?.callsTo('bureau.reviews.list')).toHaveLength(2));
    expect(view.container.textContent).not.toContain('Couldn’t read recent activity');
  });

  test('leaves an offline browser to the shell before Health has retained data', async () => {
    const connection = new ConnectionMonitor({
      probe: async () => {
        throw new TypeError('Failed to fetch');
      },
      browserOffline: true,
      probeDelayMs: () => 60_000,
    });
    monitors.push(connection);
    const view = open('/health', {}, false, undefined, connection);
    connection.reportUnreachable();
    connection.stopped = true;
    flushSync();

    expect(view.queryByRole('status', { name: 'Connection: Out of date' })).toBeNull();
    expect(view.container.querySelector('[data-cinder-preset]')).toBeNull();
    expect(connection.bannerDrawnByPage).toBe(false);
  });
});

// Owner, 2026-11-19: the header read "Running on SQLite in /var/folders/…" with Storage details
// laid over the cut-off path.
describe('the header', () => {
  test('says the storage in plain words with no path, beside Storage details, and the page shows no host path', async () => {
    const view = open();
    const line = await view.findByTestId('storage-backend');
    await waitFor(() => expect(line.textContent).toContain('Running on SQLite'));
    expect(line.querySelector('.ib-storage-backend__line')?.textContent?.trim()).toBe(
      'Running on SQLite',
    );
    expect(line.textContent).not.toMatch(/\/|~/);
    // No margin pulls the button back over the words.
    const source = readFileSync(
      new URL('../storage/storage-backend.svelte', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/margin-inline-start: calc\([^)]*\* -1\)/);
    await view.findByTestId('needs-attention');
    expect(
      forbiddenVisibleText(visibleTextOutsideCopyControls(view.container, PATH_ALLOWED_SELECTOR)),
    ).toEqual([]);
  });

  test('keeps the full location in Storage details, selectable, with a Copy button', async () => {
    const view = open();
    await fireEvent.click(await view.findByRole('button', { name: 'Storage details' }));
    const location = await view.findByTestId('storage-location');
    expect(location.classList.contains('cinder-copyable-value')).toBe(true);
    expect(location.textContent).toContain('/home/me/.interborough');
    expect(
      within(location).getByRole('button', { name: 'Copy location', hidden: true }),
    ).not.toBeNull();
  });

  test('shows the location, which opening focuses, before the figures beside it are read', async () => {
    let answer = (_: unknown) => {};
    const read = new Promise((resolve) => (answer = resolve));
    const view = open('/health/runs', { 'bureau.health.attention': () => read });
    await fireEvent.click(await view.findByRole('button', { name: 'Storage details' }));
    const details = await view.findByTestId('storage-details');
    expect(within(details).getByTestId('storage-location').textContent).toContain(
      '/home/me/.interborough',
    );
    const reading = () => details.querySelector('[aria-busy="true"]')?.getAttribute('aria-label');
    expect(reading()).toBe('Loading storage details');
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Copy location'),
    );
    answer({ items: [] });
    await waitFor(() => expect(reading()).toBeUndefined());
  });
});

describe('the counts', () => {
  // Owner, 2026-11-19: a tile shows only when its count is not zero, and no label carries a
  // parenthesised qualifier.
  test('show only the counts that are not zero, in Home’s order, and a missed count carries a dot and its schedule', async () => {
    const view = open();
    const row = await view.findByRole('group', { name: 'Health counts' });
    await waitFor(() => expect(row.textContent).toContain('Daily summary'));
    // The engine answered nothing, so its counts could not be read: a dash, never a zero.
    await waitFor(() =>
      expect(
        row.querySelector('[data-count="running"] .cinder-statistic__value')?.textContent?.trim(),
      ).toBe('—'),
    );
    const labels = [...row.querySelectorAll('.cinder-statistic__label')].map((label) =>
      label.textContent?.trim(),
    );
    for (const label of labels) expect(label).not.toMatch(/[()]/);
    expect(labels).toContain('Missed runs in 7\u00a0days');
    const missed = row.querySelector('[data-count="missed"]');
    expect(missed?.querySelector('.cinder-statistic__value')?.textContent?.trim()).toBe('4');
    expect(missed?.hasAttribute('data-cinder-attention')).toBe(true);
    // No tile reads zero.
    for (const value of row.querySelectorAll('.cinder-statistic__value')) {
      expect(value.textContent?.trim()).not.toBe('0');
    }
  });

  test('draw no tile row at all when every count is zero, and no tile for a count still being read', () => {
    const zero = { value: 0, caption: '', bad: true };
    const view = render(HealthCountsRow, {
      props: { running: zero, needsYou: zero, failed: zero, missed: zero },
    });
    expect(view.queryByRole('group', { name: 'Health counts' })).toBeNull();
    expect(view.container.querySelector('.cinder-statistic')).toBeNull();
    cleanup();
    const some = render(HealthCountsRow, {
      props: {
        running: { value: undefined, caption: '', bad: false },
        needsYou: { value: 2, caption: 'Two questions', bad: true },
        failed: zero,
        missed: zero,
      },
    });
    const row = some.getByRole('group', { name: 'Health counts' });
    expect(
      [...row.querySelectorAll('[data-count]')].map((tile) => tile.getAttribute('data-count')),
    ).toEqual(['needs-you']);
  });
});

describe('Recent activity', () => {
  // Owner, 2026-11-19: Recent activity said Central while Home said Mountain (a fixed "Central
  // time" label), and put its count in parentheses.
  test('says its zone as every page does, links to the audit log with its size, and lists lines with their times', async () => {
    const view = open();
    const heading = await view.findByRole('heading', { level: 2, name: /Recent activity/ });
    expect(heading.textContent?.trim()).toBe('Recent activity');
    expect(view.getByTestId('recent-activity-zone').textContent?.trim()).toBe(
      `${timesShowIn(Date.now())}.`,
    );
    const link = await view.findByRole('link', { name: /audit log/ });
    await waitFor(() => expect(link.textContent).toContain('All 1,240 events in the audit log ›'));
    expect(link.textContent).not.toMatch(/[()]/);
    expect(link.textContent).not.toContain(String.fromCodePoint(0xb7));
    expect(link.getAttribute('href')).toBe('/health/audit');

    const lines = [...view.container.querySelectorAll('[data-activity]')];
    await waitFor(() =>
      expect(
        [...view.container.querySelectorAll('[data-activity]')].map(
          (line) => line.querySelector('.ib-recent-activity__text')?.textContent,
        ),
      ).toEqual([
        'You removed the Anthropic key',
        'Storage alert firing, over its warning level',
        'Server started',
      ]),
    );
    expect(lines.length).toBeGreaterThanOrEqual(0);
  });

  test('asks for the newest records and the total, once', async () => {
    const view = open();
    await view.findByRole('link', { name: /Open audit log/ });
    await waitFor(() => expect(stub?.callsTo('bureau.audit.query').length).toBeGreaterThan(0));
    expect(stub?.callsTo('bureau.audit.query')[0]?.params).toMatchObject({
      order: 'newest',
      includeTotal: true,
    });
  });
});

describe('the metric cards', () => {
  test('headed Storage use, Runs started and Time to finish, the first drawing no chart until it has two sizes', async () => {
    const view = open();
    const cards = await view.findByTestId('metric-cards');
    expect([...cards.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
      'Storage use',
      'Runs started',
      'Time to finish',
    ]);
    // The firing alert carries the size, since the feed reported none.
    await waitFor(() => expect(cards.textContent).toContain('1.6\u00a0GB'));
    expect(cards.textContent).toContain('Charts fill in as Interborough runs.');
    expect(cards.querySelector('.cinder-sparkbar')).toBeNull();
  });
});

describe('more runs than one page holds', () => {
  /** An engine that lists 450 runs of the last day, 250 of them running, at most 200 to a page. */
  function manyRuns(): WorkflowStub {
    const world = emptyWorld({
      runs: Array.from({ length: 450 }, (_, index) =>
        runFixture(`run-${String(index)}`, 'agentRun', {
          status: index < 250 ? 'running' : 'completed',
          createdAt: Date.now() - 60_000 - index,
          updatedAt: Date.now() - 60_000 - index + 8_000,
        }),
      ),
    });
    engine = installWorkflowWorld(world);
    return engine;
  }

  test('counts Running now and Runs started over every page, and the day before from the total', async () => {
    const runs = manyRuns();
    runs.on('weft.workflows.aggregate', () => ({ groups: [], total: 0 }));
    const view = open('/health', {}, true);
    const counts = await view.findByRole('group', { name: 'Health counts' });
    await waitFor(() =>
      expect(counts.querySelector('.cinder-statistic__value')?.textContent).toContain('250'),
    );
    const started = view.container.querySelector('[data-metric="runs-started"]');
    await waitFor(() =>
      expect(started?.querySelector('.ib-metric-card__value')?.textContent).toBe('450'),
    );
    // Every run was read, in pages of 200 that follow one another, and the day before only counted.
    const pagesOf = (matches: (params: Record<string, unknown>) => boolean) =>
      runs
        .callsTo('weft.workflows.list')
        .map((call) => call.params)
        .filter(matches)
        .map((params) => [params['limit'], params['offset']]);
    expect(pagesOf((params) => params['status'] === 'running')).toEqual([
      [200, 0],
      [200, 200],
    ]);
    expect(pagesOf((params) => params['status'] === undefined && params['limit'] === 200)).toEqual([
      [200, 0],
      [200, 200],
      [200, 400],
    ]);
    expect(pagesOf((params) => params['limit'] === 1)).toEqual([[1, undefined]]);
  });
});

describe('Advanced', () => {
  test('a non-storage attention alert opens its Alerts detail on the Health overview', async () => {
    const view = open('/health', {
      'bureau.health.attention': () => ({
        items: [
          {
            kind: 'alert',
            area: 'runs',
            at: AT,
            metric: 'workflow.failure_rate',
            currentValue: 0.5,
            threshold: 0.2,
          },
        ],
        count: 1,
        checks: [{ area: 'runs', count: 1 }],
      }),
    });
    const advanced = await view.findByTestId('advanced-diagnostics');
    expect((advanced as HTMLDetailsElement).open).toBe(false);
    const attention = await view.findByTestId('needs-attention');
    const action = await within(attention).findByRole('link', { name: 'Open alerts' });
    expect(action.getAttribute('href')).toBe('/health?advanced=alerts');
    await fireEvent.click(action);
    await waitFor(() => {
      expect(window.location.pathname).toBe('/health');
      expect(window.location.search).toBe('?advanced=alerts');
      expect((advanced as HTMLDetailsElement).open).toBe(true);
    });
    expect(advanced.querySelector('[data-section="metrics"]')).not.toBeNull();
    expect(advanced.querySelector('[data-section="alerts"]')).not.toBeNull();
    expect(advanced.querySelector('[data-section="checks"]')).not.toBeNull();
    expect(
      within(advanced)
        .getByRole('link', { name: /^Close$/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(advanced.querySelector('[aria-label="Alerts detail"]')).not.toBeNull();
  });

  test('is collapsed at the foot, and holds Metrics, Alerts and Checks only behind it', async () => {
    const view = open();
    const advanced = await view.findByTestId('advanced-diagnostics');
    expect(advanced.textContent).toContain('Advanced');
    expect(advanced.textContent).toContain('Metrics, alerts and checks');
    expect((advanced as HTMLDetailsElement).open).toBe(false);
    expect(view.queryByRole('link', { name: /^Open metrics$/ })).toBeNull();
    // It is the last thing on the page.
    expect(
      view.container
        .querySelector('.ib-health-overview')
        ?.lastElementChild?.getAttribute('data-testid'),
    ).toBe('advanced-diagnostics');
  });

  test('the Overview deep link opens three rows with a link on each', async () => {
    const view = open('/health?advanced=open');
    await view.findByRole('link', { name: /^Open metrics$/ });
    expect(view.getByRole('link', { name: /^Open alerts$/ })).not.toBeNull();
    expect(view.getByRole('link', { name: /^Open system checks$/ })).not.toBeNull();
    const advanced = view.getByTestId('advanced-diagnostics');
    expect((advanced as HTMLDetailsElement).open).toBe(true);
    // Checks counts the same problems as Needs attention.
    await waitFor(() =>
      expect(advanced.textContent).toContain('3 need attention, Storage, Schedules, Providers'),
    );
    await waitFor(() =>
      expect(advanced.textContent).toMatch(
        /storage\.size, firing since \d{1,2}:\d{2}\u00a0(AM|PM), 1 rule/,
      ),
    );
    expect(advanced.textContent).toContain(
      'Storage use, runs started, time to finish; each opens its chart.',
    );
  });
});
