/**
 * Managed connections against a stand-in daemon. Each scenario runs the daemon command as a real
 * process, so each runs at module scope and reports from a test of the same name.
 */
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startFakeDaemon, type FakeDaemon } from './fake-managed-daemon.test-support.ts';
import {
  connectManagedCodex,
  removeManagedCodexProjects,
  stopManagedCodex,
} from './managed-server.ts';

type Mode = 'start' | 'reuse' | 'reattach';

const PROJECTS = '\n[projects."/work/app"]\ntrust_level = "trusted"\n';
const WAIT = 'Wait for the running turn to finish';
const ANSWER = 'An earlier turn is waiting for an approval';

interface Host {
  readonly daemon: FakeDaemon;
  /** Connects, then closes the client at once. */
  connect(mode: Mode, key?: string): Promise<void>;
  /** Stores a project in the home, as a server that already ran there would have. */
  trust(): Promise<void>;
  trusted(): Promise<boolean>;
  owed(): boolean;
  /** The daemon actions since the last call. */
  actions(): Promise<string[]>;
}

const recorded: { name: string; outcome: unknown }[] = [];

/** Runs `body` against a home whose managed server has connected once. */
async function scenario(name: string, body: (host: Host) => Promise<void>): Promise<void> {
  const outcome = await outcomeOf(async () => {
    const daemon = await startFakeDaemon();
    const config = join(daemon.home, 'config.toml');
    let seen = 0;
    const host: Host = {
      daemon,
      async connect(mode, key = 'fixture-key') {
        const client = await connectManagedCodex(
          {
            executable: daemon.executable,
            codexHome: daemon.home,
            credential: { kind: 'api-key', token: () => key },
            client: {},
          },
          mode,
        );
        await client.close();
      },
      trust: () => appendFile(config, PROJECTS),
      async trusted() {
        const written = await readFile(config, 'utf8');
        return written.includes('projects');
      },
      owed: () => existsSync(join(daemon.home, 'interborough-daemon-restart-owed')),
      async actions() {
        const all = await daemon.actions();
        const next = all.slice(seen);
        seen = all.length;
        return next;
      },
    };
    try {
      await host.connect('start');
      await host.actions();
      await body(host);
    } finally {
      await daemon.close();
    }
  });
  recorded.push({ name, outcome });
}

for (const mode of ['start', 'reuse', 'reattach'] as const) {
  await scenario(`${mode} removes the projects table and restarts`, async (host) => {
    await host.trust();
    await host.connect(mode);
    expect(await host.trusted()).toBe(false);
    expect(await host.actions()).toEqual(['start', 'restart']);
    expect(host.owed()).toBe(false);
  });

  await scenario(`${mode} restarts after an earlier removal`, async (host) => {
    await host.trust();
    // What the fork's child does, and what a host that stopped before restarting leaves behind.
    await removeManagedCodexProjects(host.daemon.home);
    expect(await host.actions()).toEqual([]);
    expect(host.owed()).toBe(true);
    await host.connect(mode);
    expect(await host.actions()).toEqual(['start', 'restart']);
    expect(host.owed()).toBe(false);
  });
}

await scenario('with no projects table nothing restarts', async (host) => {
  await host.connect('start');
  await host.connect('reuse');
  await host.connect('reattach');
  expect(await host.actions()).toEqual(['start', 'version', 'version']);
  expect(host.daemon.requests).toEqual([]);
});

await scenario('a restart that fails is still owed', async (host) => {
  await host.trust();
  host.daemon.failOnce('restart');
  expect((await outcomeOf(() => host.connect('reuse'))) as Error).toBeInstanceOf(Error);
  expect(host.owed()).toBe(true);
  await host.actions();
  await host.connect('reuse');
  expect(await host.actions()).toEqual(['start', 'restart']);
  expect(host.owed()).toBe(false);
});

await scenario('a running thread is never restarted under', async (host) => {
  // The server lists one thread a page: the active one is on the second.
  host.daemon.threads.set('quiet', 'idle');
  host.daemon.threads.set('busy', 'active');
  await host.trust();
  for (const mode of ['reuse', 'start'] as const) {
    const refused = await outcomeOf(() => host.connect(mode));
    expect((refused as Error).message).toContain(WAIT);
  }
  await host.connect('reattach');
  expect(await host.actions()).not.toContain('restart');
  expect(host.owed()).toBe(true);
  expect(new Set(host.daemon.requests.map(({ method }) => method))).toEqual(
    new Set(['thread/loaded/list', 'thread/read']),
  );

  host.daemon.threads.set('busy', 'idle');
  await host.connect('reuse');
  expect(await host.actions()).toEqual(['start', 'restart']);
  expect(host.owed()).toBe(false);
});

await scenario('a changed credential ends a turn that only waits for an answer', async (host) => {
  host.daemon.threads.set('parked', 'waiting');
  await host.trust();
  const refused = await outcomeOf(() => host.connect('start'));
  expect((refused as Error).message).toContain(ANSWER);
  expect(await host.actions()).not.toContain('restart');

  await host.connect('start', 'second-key');
  expect(await host.actions()).toEqual(['start', 'restart']);
  expect(host.owed()).toBe(false);
});

await scenario('a changed credential leaves a running turn alone', async (host) => {
  host.daemon.threads.set('parked', 'waiting');
  host.daemon.threads.set('busy', 'active');
  await host.trust();
  const refused = await outcomeOf(() => host.connect('start', 'second-key'));
  expect((refused as Error).message).toContain(WAIT);
  expect(await host.actions()).not.toContain('restart');
  expect(host.owed()).toBe(true);
});

await scenario('connections that arrive together restart once', async (host) => {
  await host.trust();
  await Promise.all([host.connect('reuse'), host.connect('reuse')]);
  const actions = await host.actions();
  expect(actions.filter((action) => action === 'restart')).toHaveLength(1);
});

await scenario('a file another owner wrote is left alone', async (host) => {
  const config = `model = "mine"\n${PROJECTS}`;
  await writeFile(join(host.daemon.home, 'config.toml'), config);
  await host.connect('reuse');
  await host.connect('reattach');
  expect(await readFile(join(host.daemon.home, 'config.toml'), 'utf8')).toBe(config);
  expect(await host.actions()).toEqual(['version', 'version']);
});

// Real time: the stop's own limit is what ends the command.
await scenario('a stop command that ignores the end signal is over at the limit', async (host) => {
  const child = join(host.daemon.home, 'child');
  await writeFile(
    host.daemon.executable,
    `#!/bin/sh\ntrap '' TERM\nsleep 600 &\necho $! > "${child}"\nwait\n`,
  );
  try {
    const refused = await outcomeOf(() =>
      stopManagedCodex(host.daemon.executable, host.daemon.home, 'api-key'),
    );
    expect((refused as Error).message).toContain('could not stop');
    expect(existsSync(join(host.daemon.home, 'interborough-daemon-binding'))).toBe(true);
  } finally {
    process.kill(Number(await readFile(child, 'utf8')), 'SIGKILL');
  }
});

for (const { name, outcome } of recorded.splice(0)) test(name, () => rethrow(outcome));
