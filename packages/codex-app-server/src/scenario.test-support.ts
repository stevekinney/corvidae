/**
 * Runs each scenario that starts a real process at module scope, where Bun applies no per-test
 * clock, and reports its outcome from a test of the same name. `scenario` runs one body to its end
 * (a hung body fails after the awake-time hang guard), `reportScenarios` registers the tests.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { test } from 'bun:test';

import type { CodexAppServerClient } from './client.ts';
import {
  startFakeClient,
  type FakeClient,
  type FakeClientOptions,
} from './fake-client.test-support.ts';

export interface ScenarioContext {
  /** A directory of the scenario's own, removed when it ends. */
  readonly scratch: string;
  /** Starts a client on the fake App Server; it is closed when the scenario ends. */
  start(options?: FakeClientOptions): Promise<FakeClient>;
  /** Closes `client` when the scenario ends. */
  adopt(client: CodexAppServerClient): CodexAppServerClient;
}

const recorded: { name: string; outcome: unknown }[] = [];

export async function scenario(
  name: string,
  body: (context: ScenarioContext) => Promise<void>,
): Promise<void> {
  const outcome = await outcomeOf(async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'codex-app-server-'));
    const clients: CodexAppServerClient[] = [];
    const adopt = (client: CodexAppServerClient): CodexAppServerClient => {
      clients.push(client);
      return client;
    };
    try {
      await body({
        scratch,
        adopt,
        start: async (options) => {
          const started = await startFakeClient(options);
          adopt(started.client);
          return started;
        },
      });
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await rm(scratch, { recursive: true, force: true });
    }
  });
  recorded.push({ name, outcome });
}

/** Registers one test per recorded scenario, which fails with what its scenario threw. */
export function reportScenarios(): void {
  for (const { name, outcome } of recorded.splice(0)) test(name, () => rethrow(outcome));
}
