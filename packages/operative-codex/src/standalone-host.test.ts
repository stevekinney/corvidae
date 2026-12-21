import {
  CodexRequestError,
  readCodexRateLimits,
  type CodexAppServerClient,
  type CodexReading,
  type GetAccountRateLimitsResponse,
} from '@lostgradient/codex-app-server';
import { parseDiscoveryResponse } from '@lostgradient/model-connections';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { KEY_SENTINEL, SENTINEL, hostFixture } from './bound-codex.test-support.ts';
import type { BoundCodexClient } from './codex-connection-binding.ts';
import { codexQuotaOf } from './codex-quota.ts';
import { fakeItems } from './fake-codex-daemon.test-support.ts';
import {
  runDelegatedChildExample,
  runDirectSessionExample,
} from './standalone-examples.test-support.ts';

// The real client must fit the port the runs use; the compiler checks this line.
export const realClientFits = (client: CodexAppServerClient): BoundCodexClient => client;

let host = hostFixture();
afterEach(() => host.daemon.dispose());
const fresh = () => {
  host.daemon.dispose();
  host = hostFixture();
};

describe('AC3: a standalone host runs both examples', () => {
  it('runs the direct session example, two turns on one thread, releasing each client once', async () => {
    fresh();
    const events: unknown[] = [];
    const running = runDirectSessionExample(
      { ...host.bindingOptions(), approve: host.approve, onItem: (item) => events.push(item) },
      '/work/app',
    );
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the first turn' });
    host.daemon.latest?.item(fakeItems.command('c1', 'bun test', SENTINEL));
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'one failing test'));
    host.daemon.latest?.complete('completed');
    await waitUntil(() => host.daemon.counters.startTurns === 2, { message: 'the second turn' });
    host.daemon.latest?.complete('completed');
    const outcomes = await running;
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['completed', 'completed']);
    expect(host.daemon.counters.resumedThreads).toBe(1);
    expect(host.daemon.clients.map((client) => client.closes)).toEqual([1, 1]);
    // Nothing a run reports names a credential, and command output never leaves the daemon.
    const everything = JSON.stringify([outcomes, events, host.approvals]);
    expect(everything).not.toContain(SENTINEL);
    expect(everything).not.toContain(KEY_SENTINEL);
    expect(events).toContainEqual({
      id: 'c1',
      type: 'commandExecution',
      command: 'bun test',
      exitCode: 0,
      status: 'completed',
    });
  });

  it('runs the delegated child example and stops it with an abort signal', async () => {
    fresh();
    const controller = new AbortController();
    const running = runDelegatedChildExample(
      { ...host.bindingOptions(), approve: host.approve },
      { app: '/work/app', docs: '/work/docs' },
      controller.signal,
    );
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the child turn' });
    controller.abort();
    const outcome = await running;
    expect(outcome.status).toBe('cancelled');
    expect(host.daemon.threadParameters[0]?.cwd).toBe('/work/docs');
    expect(host.daemon.counters.closes).toBe(1);
  });

  it('is reachable from no application or plugin', async () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const seen = new Set<string>();
    const externals = new Set<string>();
    const queue = ['./standalone-examples.test-support.ts', './index.ts'];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = await Bun.file(new URL(file, import.meta.url)).text();
      for (const { path } of transpiler.scanImports(source)) {
        if (path.startsWith('./')) queue.push(path);
        else externals.add(path);
        // A path that leaves `src` would reach another package's files by relative path.
        expect(path.startsWith('../')).toBe(false);
      }
    }
    expect(seen.size).toBeGreaterThan(8);
    expect([...externals].filter((name) => /interborough|plugin/i.test(name))).toEqual([]);
    expect([...externals].toSorted()).toContain('@lostgradient/model-connections');
  });
});

describe('AC3: unavailable account limits stay unknown', () => {
  const known = (rateLimits: unknown): CodexReading<GetAccountRateLimitsResponse> => ({
    status: 'known',
    value: { rateLimits } as GetAccountRateLimitsResponse,
  });
  const window = (usedPercent: unknown) => ({ primary: { usedPercent } });

  it('reads a refused rate limit read as no quota, never as zero or unlimited', async () => {
    const reading = await readCodexRateLimits({
      readRateLimits: async () => {
        throw new CodexRequestError('account/rateLimits/read', -32600, 'environment credential');
      },
    });
    expect(codexQuotaOf(reading, 1)).toBeUndefined();
    const parsed = parseDiscoveryResponse({ models: [], health: 'healthy' }, 10);
    expect(parsed.ok && parsed.value.quota).toBeUndefined();
  });

  it('keeps a partial allowance measured, an exhausted one measured zero, and parses both', () => {
    const half = codexQuotaOf(known(window(40)), 5);
    expect(half).toEqual({
      remaining: 60,
      limit: 100,
      unit: 'percent',
      source: 'codex',
      observedAt: 5,
    });
    const spent = codexQuotaOf(known(window(100)), 5);
    expect(spent?.remaining).toBe(0);
    for (const quota of [half, spent]) {
      expect(parseDiscoveryResponse({ models: [], health: 'healthy', quota }, 10).ok).toBe(true);
    }
  });

  it('treats every malformed, truncated or contradictory reading as unknown', () => {
    const unknown = [
      { status: 'unknown', reason: 'no-account' },
      { status: 'unknown', reason: 'malformed' },
      known(null),
      known('50'),
      known({}),
      known({ primary: null }),
      known({ primary: {} }),
      known(window(Number.NaN)),
      known(window(-1)),
      known(window(101)),
      known(window('50')),
      known(window(Number.POSITIVE_INFINITY)),
      // Supplied only by the prototype, so not a reading the provider gave.
      known(Object.create({ primary: { usedPercent: 10 } })),
      known({ primary: Object.create({ usedPercent: 10 }) }),
    ] as CodexReading<GetAccountRateLimitsResponse>[];
    for (const reading of unknown) expect(codexQuotaOf(reading, 1)).toBeUndefined();
  });
});
