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
  it('runs the direct session example: two turns on one thread, each client released once', async () => {
    fresh();
    const running = runDirectSessionExample(
      host.bindingOptions(),
      '/work/app',
      host.turnInput().approvals,
      ['check the tests', 'and the lint'],
    );
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the first turn' });
    host.daemon.latest?.item(fakeItems.command('c1', 'bun test', '1 fail'));
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'one failing test'));
    host.daemon.latest?.complete('completed');
    await waitUntil(() => host.daemon.counters.startTurns === 2, { message: 'the second turn' });
    host.daemon.latest?.complete('completed');
    const events = await running;
    expect(events.filter((event) => event.type === 'message')).toEqual([
      expect.objectContaining({ text: 'one failing test' }),
    ]);
    expect(host.daemon.inputs).toEqual(['check the tests', 'and the lint']);
    expect(host.daemon.counters.resumedThreads).toBe(1);
    expect(host.daemon.clients.map((client) => client.closes)).toEqual([1, 1]);
    expect(host.daemon.connects.map((connect) => connect.billing)).toEqual([
      'plan-token',
      'plan-token',
    ]);
    // Nothing a run reports names a credential, and command output never leaves the daemon.
    const everything = JSON.stringify([events, host.reviews]);
    expect(everything).not.toContain(SENTINEL);
    expect(everything).not.toContain(KEY_SENTINEL);
  });

  it('runs the delegated child example in the named directory and stops it with an abort signal', async () => {
    fresh();
    const controller = new AbortController();
    const { result } = runDelegatedChildExample(
      host.bindingOptions(),
      { app: '/work/app', docs: '/work/docs' },
      { directory: 'docs', task: 'fix the docs' },
      controller.signal,
    );
    const rejected = result.then(
      () => undefined,
      (error: unknown) => error,
    );
    await waitUntil(() => host.daemon.counters.startTurns === 1, { message: 'the child turn' });
    controller.abort();
    expect(((await rejected) as Error).name).toBe('AbortError');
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

  it('treats a known answer with no value as unknown, without throwing', () => {
    for (const value of [null, undefined, 'text', 7, []]) {
      const reading = {
        status: 'known',
        value,
      } as unknown as CodexReading<GetAccountRateLimitsResponse>;
      expect(codexQuotaOf(reading, 1)).toBeUndefined();
    }
    // A value supplied only by the prototype is not the provider's reading.
    const inherited = {
      status: 'known',
      value: Object.create({ rateLimits: window(10) }),
    } as unknown as CodexReading<GetAccountRateLimitsResponse>;
    expect(codexQuotaOf(inherited, 1)).toBeUndefined();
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
