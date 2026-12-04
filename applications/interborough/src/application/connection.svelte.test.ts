/**
 * The connection monitor on its own: what makes the server unreachable, how it learns the server is
 * back, and what it does about it. The view frame's reading of it is in `states-matrix.test.ts`.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { bureauClient } from '~/src/lib/bureau-api.ts';
import {
  askAgainAfterOutage,
  CONNECTION_MAX_ATTEMPTS,
  CONNECTION_RETRY_LABEL,
  connectionBannerPreset,
  ConnectionMonitor,
  connectionProbeDelayMs,
} from './connection.svelte.ts';
import { RETRY_LABEL } from './copy/views.ts';

// COR-2489: Home's banner said "Retry now" over a failed row and a full-page error that said
// "Try again". The shell's connection banner says the app's one word for asking again.
describe('the connection banner’s retry', () => {
  test('has the one label the full-page error and a failed card use, and the shell passes it', () => {
    expect(CONNECTION_RETRY_LABEL).toBe(RETRY_LABEL);
    expect(CONNECTION_RETRY_LABEL).toBe('Try again');
    const shell = readFileSync(new URL('./shell/shell.svelte', import.meta.url), 'utf8');
    const start = shell.indexOf('preset={connectionBannerPreset(connection)}');
    expect(start).toBeGreaterThan(-1);
    const banner = shell.slice(start, shell.indexOf('/>', start));
    expect(banner).toContain('retryLabel={CONNECTION_RETRY_LABEL}');
  });

  test('every page that draws the connection banner itself passes the same label', () => {
    for (const page of [
      '../routes/schedules/schedule-list.svelte',
      '../routes/goals/goal-list.svelte',
      '../routes/workflow-definitions/workflow-editor.svelte',
      '../routes/workflow-definitions/workflow-detail.svelte',
      '../routes/agents/agent-access.svelte',
    ]) {
      const source = readFileSync(new URL(page, import.meta.url), 'utf8');
      const start = source.indexOf('preset={connectionBannerPreset(');
      expect(start, page).toBeGreaterThan(-1);
      expect(source.slice(start, source.indexOf('/>', start)), page).toContain(
        'retryLabel={CONNECTION_RETRY_LABEL}',
      );
    }
  });
});

const monitors: ConnectionMonitor[] = [];
afterEach(() => {
  for (const monitor of monitors.splice(0)) monitor.dispose();
});

function open(probe: () => Promise<unknown>, onRecovered?: () => void) {
  const monitor = new ConnectionMonitor({
    probe,
    ...(onRecovered === undefined ? {} : { onRecovered }),
    probeDelayMs: () => 1,
    browserOffline: false,
  });
  monitors.push(monitor);
  return monitor;
}

describe('connectionProbeDelayMs', () => {
  test('doubles from one second and stops at eight', () => {
    expect([1, 2, 3, 4, 5, 9].map(connectionProbeDelayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 8_000, 8_000,
    ]);
  });
});

describe('connectionBannerPreset', () => {
  test('the browser being offline wins, then stopped retries, then a server that does not answer', () => {
    expect(connectionBannerPreset({ browserOffline: true, stopped: true })).toBe('offline');
    expect(connectionBannerPreset({ browserOffline: true, stopped: false })).toBe('offline');
    expect(connectionBannerPreset({ browserOffline: false, stopped: true })).toBe('stopped');
    expect(connectionBannerPreset({ browserOffline: false, stopped: false })).toBe('unreachable');
  });
});

describe('a page that says the unreachable state itself', () => {
  test('is recorded on the monitor, which the shell reads to keep its banner out, and is undone', () => {
    const monitor = open(() => Promise.resolve());
    expect(monitor.shownInPlace).toBe(false);
    monitor.setShownInPlace(true);
    expect(monitor.shownInPlace).toBe(true);
    monitor.setShownInPlace(false);
    expect(monitor.shownInPlace).toBe(false);
  });

  test('does not make the server reachable: the changes stay held', () => {
    const monitor = open(() => Promise.reject(new Error('down')));
    monitor.reportUnreachable();
    monitor.setShownInPlace(true);
    expect(monitor.unreachable).toBe(true);
  });
});

describe('ConnectionMonitor', () => {
  test('probes until the server answers, then says so once and refetches', async () => {
    let answers = false;
    let probes = 0;
    let recovered = 0;
    const monitor = open(
      async () => {
        probes += 1;
        if (!answers) throw new TypeError('Failed to fetch');
        return new Response('ok');
      },
      () => {
        recovered += 1;
      },
    );
    monitor.reportUnreachable();
    expect(monitor.unreachable).toBe(true);
    await waitUntil(() => probes >= 3, { message: 'three probes while down' });
    expect(monitor.unreachable).toBe(true);
    expect(recovered).toBe(0);

    answers = true;
    await waitUntil(() => !monitor.unreachable, { message: 'the server answering' });
    expect(recovered).toBe(1);
    const settled = probes;
    await quietFor(50);
    expect(probes).toBe(settled);
  });

  test('check asks once, now, and finds the server down or up', async () => {
    let answers = false;
    const monitor = open(async () => {
      if (!answers) throw new TypeError('Failed to fetch');
      return new Response('ok');
    });
    await monitor.check();
    expect(monitor.unreachable).toBe(true);
    answers = true;
    await monitor.check();
    expect(monitor.unreachable).toBe(false);
  });

  test('a reachable answer records when the server last answered', async () => {
    let now = 1_000;
    const monitor = new ConnectionMonitor({ probe: async () => 1, now: () => now });
    monitors.push(monitor);
    expect(monitor.lastHealthyAt).toBe(1_000);
    now = 5_000;
    monitor.reportReachable();
    expect(monitor.lastHealthyAt).toBe(5_000);
  });

  test('reads the query cache: an unanswered query makes it unreachable, and no query result clears it', async () => {
    let recovered = 0;
    let now = 1_000;
    // The probe never answers: the host is stopped.
    const monitor = new ConnectionMonitor({
      probe: async () => {
        throw new TypeError('Failed to fetch');
      },
      onRecovered: () => {
        recovered += 1;
      },
      probeDelayMs: () => 60_000,
      now: () => now,
    });
    monitors.push(monitor);
    const queryClient = new QueryClient();
    const stop = monitor.observe(queryClient);
    await queryClient
      .fetchQuery({
        queryKey: ['down'],
        queryFn: () => Promise.reject(new TypeError('Failed to fetch')),
        retry: false,
      })
      .catch(() => undefined);
    expect(monitor.unreachable).toBe(true);
    const stoppedAt = monitor.lastHealthyAt;

    now = 9_000;
    // A plain success, a probe that swallows its failure (the reviews view, COR-1612), one that
    // settles it (the schedules overlay), and a value written to the cache, all against a dead host.
    await queryClient.fetchQuery({ queryKey: ['up'], queryFn: async () => 1 });
    await queryClient.fetchQuery({
      queryKey: ['view', 'reviews'],
      queryFn: async () => {
        try {
          throw new TypeError('Failed to fetch');
        } catch {
          return { empty: false };
        }
      },
    });
    await queryClient.fetchQuery({
      queryKey: ['overlay'],
      queryFn: async () => {
        const settled = await Promise.allSettled([Promise.reject(new TypeError('x'))]);
        return settled.length;
      },
    });
    queryClient.setQueryData(['manual'], 1);

    expect(monitor.unreachable).toBe(true);
    expect(recovered).toBe(0);
    // The age of the data on screen does not move either: nothing newer arrived.
    expect(monitor.lastHealthyAt).toBe(stoppedAt);
    stop();
  });

  test('while reachable, a query success moves the age of the data forward', async () => {
    let now = 1_000;
    const monitor = new ConnectionMonitor({ probe: async () => 1, now: () => now });
    monitors.push(monitor);
    const queryClient = new QueryClient();
    const stop = monitor.observe(queryClient);
    now = 4_000;
    await queryClient.fetchQuery({ queryKey: ['up'], queryFn: async () => 1 });
    expect(monitor.lastHealthyAt).toBe(4_000);
    stop();
  });

  test('a query that failed with a server fault does not make it unreachable', async () => {
    const monitor = open(async () => new Response('ok'));
    const queryClient = new QueryClient();
    const stop = monitor.observe(queryClient);
    await queryClient
      .fetchQuery({
        queryKey: ['broken'],
        queryFn: () => Promise.reject(new Error('The server broke.')),
        retry: false,
      })
      .catch(() => undefined);
    expect(monitor.unreachable).toBe(false);
    stop();
  });

  test('counts each probe from 1 and stops after eight failures, leaving Try again', async () => {
    let probes = 0;
    const monitor = open(async () => {
      probes += 1;
      throw new TypeError('Failed to fetch');
    });
    monitor.reportUnreachable();
    expect(monitor.attempt).toBe(1);
    expect(monitor.retryInSeconds).toBe(1);
    expect(monitor.stopped).toBe(false);

    await waitUntil(() => monitor.stopped, { message: 'the probes running out' });
    expect(CONNECTION_MAX_ATTEMPTS).toBe(8);
    expect(probes).toBe(CONNECTION_MAX_ATTEMPTS);
    expect(monitor.attempt).toBe(CONNECTION_MAX_ATTEMPTS);
    expect(monitor.retryInSeconds).toBeUndefined();
    expect(monitor.unreachable).toBe(true);
    await quietFor(50);
    expect(probes).toBe(CONNECTION_MAX_ATTEMPTS);
  });

  test('the countdown follows the clock while the next probe waits, and ends when probing stops', async () => {
    let now = 10_000;
    const monitor = new ConnectionMonitor({
      probe: async () => {
        throw new TypeError('Failed to fetch');
      },
      probeDelayMs: () => 60_000,
      now: () => now,
      browserOffline: false,
    });
    monitors.push(monitor);
    monitor.reportUnreachable();
    expect([monitor.attempt, monitor.retryInSeconds]).toEqual([1, 60]);

    now = 13_500;
    await waitUntil(() => monitor.retryInSeconds === 57, { message: 'the countdown ticking' });
    monitor.dispose();
    expect(monitor.retryInSeconds).toBeUndefined();
  });

  test('Try again after the probes stopped counts from 1 again and finds the server when it is back', async () => {
    let answers = false;
    let recovered = 0;
    const monitor = open(
      async () => {
        if (!answers) throw new TypeError('Failed to fetch');
        return new Response('ok');
      },
      () => {
        recovered += 1;
      },
    );
    monitor.reportUnreachable();
    await waitUntil(() => monitor.stopped, { message: 'the probes running out' });

    answers = true;
    await monitor.retryNow();
    expect(monitor.unreachable).toBe(false);
    expect(monitor.stopped).toBe(false);
    expect(monitor.attempt).toBe(0);
    expect(recovered).toBe(1);
  });

  test('Try again while the server is still down starts the count again', async () => {
    const monitor = new ConnectionMonitor({
      probe: async () => {
        throw new TypeError('Failed to fetch');
      },
      probeDelayMs: () => 60_000,
      browserOffline: false,
    });
    monitors.push(monitor);
    monitor.reportUnreachable();
    await monitor.retryNow();
    expect(monitor.unreachable).toBe(true);
    expect(monitor.stopped).toBe(false);
    expect(monitor.attempt).toBe(1);
    expect(monitor.retryInSeconds).toBe(60);
  });

  test('the browser going offline makes it unreachable and says why, and coming back asks the server', async () => {
    let probes = 0;
    const monitor = open(async () => {
      probes += 1;
      return new Response('ok');
    });
    expect(monitor.browserOffline).toBe(false);
    monitor.setBrowserOffline(true);
    expect(monitor.browserOffline).toBe(true);
    expect(monitor.unreachable).toBe(true);

    monitor.setBrowserOffline(false);
    expect(monitor.browserOffline).toBe(false);
    await waitUntil(() => !monitor.unreachable, { message: 'the server answering after online' });
    expect(probes).toBeGreaterThan(0);
  });

  test('starts out offline when the browser already says so', () => {
    const monitor = new ConnectionMonitor({ probe: async () => 1, browserOffline: true });
    monitors.push(monitor);
    expect(monitor.browserOffline).toBe(true);
  });

  test('a page that draws the banner claims it, and the claim ends with the page', () => {
    const monitor = new ConnectionMonitor({ probe: async () => 1 });
    monitors.push(monitor);
    expect(monitor.bannerDrawnByPage).toBe(false);
    const release = monitor.claimBanner();
    expect(monitor.bannerDrawnByPage).toBe(true);
    release();
    expect(monitor.bannerDrawnByPage).toBe(false);
  });
});

describe('asking again once the server answers', () => {
  test('asks again for a view whose request went out while the host was down, and takes the new answer', async () => {
    // A view opened during the outage: its request went to the dead host and has not been refused
    // yet when the probe finds the host back, so its query has no data and a fetch in flight. The
    // view's probe nests a shared load under it, as the Workflows list's does (`probeWorkflowList`).
    const queryClient = new QueryClient();
    const refusals: ((error: unknown) => void)[] = [];
    let loads = 0;
    const observer = new QueryObserver(queryClient, {
      queryKey: ['view', 'workflows'],
      retry: false,
      queryFn: () =>
        queryClient.fetchQuery({
          queryKey: ['catalog'],
          retry: false,
          queryFn: ({ signal }) => {
            loads += 1;
            if (loads > 1) return Promise.resolve(['digest']);
            return new Promise<string[]>((_resolve, reject) => {
              refusals.push(reject);
              signal.addEventListener('abort', () => undefined);
            });
          },
        }),
    });
    const stop = observer.subscribe(() => undefined);
    await waitUntil(() => loads === 1);

    const asked = askAgainAfterOutage(queryClient);
    // The dead host's refusal lands after the host came back; it answers nothing now.
    refusals[0]?.(new TypeError('Failed to fetch'));
    await asked;

    await waitUntil(() => observer.getCurrentResult().status !== 'pending');
    expect(observer.getCurrentResult().status).toBe('success');
    expect(observer.getCurrentResult().data).toEqual(['digest']);
    expect(loads).toBe(2);
    stop();
  });
});

describe('a refused connection through the generated Bureau client', () => {
  test('makes the server unreachable, as every other failed request does', async () => {
    const monitor = open(() => new Promise(() => undefined));
    const queryClient = new QueryClient();
    const stop = monitor.observe(queryClient);
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(() => Promise.reject(new TypeError('Failed to fetch')), {
      preconnect: original.preconnect,
    });
    try {
      await queryClient
        .fetchQuery({
          queryKey: ['bureau', 'deployment'],
          queryFn: () => bureauClient['bureau.deployment.get']({}),
          retry: false,
        })
        .catch(() => undefined);
    } finally {
      globalThis.fetch = original;
    }
    expect(monitor.unreachable).toBe(true);
    stop();
  });
});
