/**
 * The host helpers against real child processes: a throwaway `codex` shell script that logs every
 * argument it receives, and the scripted fake App Server. Each scenario waits on conditions, never
 * on time, and uses no installed Codex and no account.
 */
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CodexAppServerClient } from './client.ts';
import type { CodexCredential } from './credential.ts';
import { everythingShown, leaksPartOf } from './error-text.test-support.ts';
import { CodexProcessExitedError } from './errors.ts';
import { startFakeClient } from './fake-client.test-support.ts';
import type { CodexCatalogIdentity } from './host-catalog-store.ts';
import { createCodexModelCatalog, type CodexModelSource } from './host-catalog.ts';
import { locateCodexExecutable, requirePinnedCodex } from './host-executable.ts';
import { createCodexActiveTurns, createCodexHostLifecycle } from './host-lifecycle.ts';
import { ManualTimers } from './manual-timers.test-support.ts';
import { reportScenarios, scenario } from './scenario.test-support.ts';
import {
  withEnvironmentVariable,
  withTemporaryDirectory,
} from './test-environment-configuration.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

const SENTINEL = 'sentinel-token-7e3a91d4c2b8';

const identity: CodexCatalogIdentity = {
  account: 'account-alpha',
  revision: 'revision-one',
  billing: 'plan-token',
  executableVersion: PINNED_CODEX_VERSION,
};

const credential: CodexCredential = { kind: 'plan-token', token: () => SENTINEL };

function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A `codex` stand-in that appends its arguments to `log` and answers `--version` with `version`. */
async function writeFakeBinary(
  path: string,
  log: string,
  version: string,
  mode = 0o755,
): Promise<void> {
  await writeFile(
    path,
    `#!/bin/sh\necho "$*" >> '${log}'\n[ "$1" = "--version" ] && echo "codex-cli ${version}"\nexit 0\n`,
  );
  await chmod(path, mode);
}

async function logOf(log: string): Promise<string[]> {
  try {
    const text = await readFile(log, 'utf8');
    return text.trim().split('\n');
  } catch {
    return [];
  }
}

await scenario(
  'an installed pinned binary is found by running only --version; nothing else is executed or installed',
  async ({ scratch }) => {
    const log = join(scratch, 'calls.log');
    const pinned = join(scratch, 'pinned-codex');
    const old = join(scratch, 'old-codex');
    await writeFakeBinary(pinned, log, PINNED_CODEX_VERSION);
    await writeFakeBinary(old, log, '0.1.0');

    const found = await locateCodexExecutable({ candidates: [pinned] });
    expect(found).toEqual({ status: 'ready', executable: pinned, version: PINNED_CODEX_VERSION });
    expect(requirePinnedCodex(found).executable).toBe(pinned);
    expect(await logOf(log)).toEqual(['--version']);
    const files = await readdir(scratch);
    expect(files.toSorted()).toEqual(['calls.log', 'old-codex', 'pinned-codex']);

    const incompatible = await locateCodexExecutable({ candidates: [old] });
    expect(incompatible).toEqual({ status: 'incompatible', executable: old, version: '0.1.0' });
    expect(() => requirePinnedCodex(incompatible)).toThrow('not the pinned release');
    // Probed again: still only `--version`, never `app-server`.
    expect(await logOf(log)).toEqual(['--version', '--version']);
  },
);

await scenario(
  'the version probe runs without credentials from the host environment',
  async ({ scratch }) => {
    const log = join(scratch, 'calls.log');
    const probed = join(scratch, 'probed-codex');
    await writeFile(
      probed,
      `#!/bin/sh\necho "$*:\${OPENAI_API_KEY:+leaked}\${ACCESS_TOKEN:+leaked}" >> '${log}'\necho "codex-cli ${PINNED_CODEX_VERSION}"\n`,
    );
    await chmod(probed, 0o755);
    await withEnvironmentVariable('OPENAI_API_KEY', SENTINEL, async () => {
      await withEnvironmentVariable('ACCESS_TOKEN', `${SENTINEL}-plan`, async () => {
        const found = await locateCodexExecutable({ candidates: [probed] });
        expect(found.status).toBe('ready');
      });
    });
    expect(await logOf(log)).toEqual(['--version:']);
  },
);

await scenario(
  'a version probe that never answers is killed when the injected clock fires',
  async ({ scratch }) => {
    const hung = join(scratch, 'hung-codex');
    await writeFile(hung, '#!/bin/sh\nexec sleep 300\n');
    await chmod(hung, 0o755);
    const timers = new ManualTimers();
    const locating = locateCodexExecutable({
      candidates: [hung],
      probeTimeoutMilliseconds: 4321,
      timers,
    });
    await waitUntil(() => timers.pending.size === 1, { message: 'the probe limit to be set' });
    expect(timers.delays).toEqual([4321]);
    timers.fire();
    expect(await locating).toEqual({
      status: 'incompatible',
      executable: hung,
      version: undefined,
    });
    expect(timers.pending.size).toBe(0);
  },
);

await scenario('a missing or non-executable candidate is never run', async ({ scratch }) => {
  const log = join(scratch, 'calls.log');
  const unexecutable = join(scratch, 'unexecutable-codex');
  await writeFakeBinary(unexecutable, log, PINNED_CODEX_VERSION, 0o644);
  const resolution = await locateCodexExecutable({
    candidates: [join(scratch, 'absent-codex'), unexecutable],
  });
  expect(resolution).toEqual({ status: 'missing' });
  expect(() => requirePinnedCodex(resolution)).toThrow('not installed');
  expect(await logOf(log)).toEqual([]);
});

await scenario(
  'a refresh on a real client saves the catalog, and the credential reaches no argument, diagnostic, cache or error',
  async ({ scratch, start }) => {
    const cache = join(scratch, 'codex', 'models.json');
    const diagnostics: unknown[] = [];
    const clients: CodexAppServerClient[] = [];
    const catalog = createCodexModelCatalog({
      file: cache,
      identify: async () => identity,
      connect: async () => {
        const { client } = await start({
          credential,
          onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
        });
        clients.push(client);
        return client;
      },
    });
    const result = await catalog.refresh();
    expect(result).toMatchObject({
      status: 'fresh',
      billing: 'plan-token',
      models: [{ model: 'gpt-5', displayName: 'GPT-5' }],
    });
    const selected = await catalog.select('gpt-5');
    expect(selected?.displayName).toBe('GPT-5');
    expect(await readdir(join(scratch, 'codex'))).toEqual(['models.json']);

    // A second client on the same credential shows what a child is given.
    const { client: probe, diagnostics: probeDiagnostics } = await start({ credential });
    const { arguments: argumentList } = await probe.request<{ arguments: string[] }>(
      'fake/arguments',
    );
    await probe.request('fake/stderr', { text: `leaking ${SENTINEL}\n` });
    const failure = await rejectionOf(probe.request('fake/exit'));
    const shown = [
      await readFile(cache, 'utf8'),
      JSON.stringify(argumentList),
      JSON.stringify(diagnostics),
      JSON.stringify(probeDiagnostics),
      everythingShown(failure),
    ].join('\n');
    expect(shown).not.toContain(SENTINEL);
    expect(leaksPartOf(shown, SENTINEL)).toBe(false);
    expect(failure).toBeInstanceOf(CodexProcessExitedError);
    expect((failure as CodexProcessExitedError).standardErrorTail).toContain('[redacted]');
  },
);

await scenario(
  'a child that exits during a refresh fails it, leaves no child or home, and saves nothing',
  async ({ scratch }) => {
    await withTemporaryDirectory(scratch, async () => {
      const cache = join(scratch, 'keep', 'models.json');
      let pid: number | undefined;
      const catalog = createCodexModelCatalog({
        file: cache,
        identify: async () => identity,
        connect: async (): Promise<CodexModelSource> => {
          const { client } = await startFakeClient({ credential });
          pid = client.processId;
          return {
            close: () => client.close(),
            listModels: () => client.request('fake/exit'),
          };
        },
      });
      const error = await rejectionOf(catalog.refresh());
      expect(error).toBeInstanceOf(CodexProcessExitedError);
      expect(everythingShown(error)).not.toContain(SENTINEL);
      await waitUntil(() => !isAlive(pid), { message: 'the child to be gone' });
      // Neither a home nor a catalog file is left.
      expect(await readdir(scratch)).toEqual([]);
    });
  },
);

await scenario(
  'cancelling a refresh while the model list is pending ends the child and removes its home',
  async ({ scratch }) => {
    await withTemporaryDirectory(scratch, async () => {
      const log = join(scratch, 'received.log');
      const cache = join(scratch, 'keep', 'models.json');
      let pid: number | undefined;
      const catalog = createCodexModelCatalog({
        file: cache,
        identify: async () => identity,
        connect: async () => {
          const { client } = await startFakeClient({
            credential,
            logPath: log,
            unanswered: ['model/list'],
            // Only the cancellation can end this request, never the client's own time limit.
            requestTimeoutMilliseconds: 24 * 60 * 60 * 1000,
          });
          pid = client.processId;
          return client;
        },
      });
      const controller = new AbortController();
      const refreshing = rejectionOf(catalog.refresh({ signal: controller.signal }));
      await waitUntil(
        async () => {
          const received = await logOf(log);
          return received.includes('model/list');
        },
        {
          message: 'the model list request to reach the child',
        },
      );
      controller.abort();
      const cancelled = await refreshing;
      expect((cancelled as Error).name).toBe('AbortError');
      await waitUntil(() => !isAlive(pid), { message: 'the child to be gone' });
      await waitUntil(
        async () => {
          const remaining = await readdir(scratch);
          return remaining.every((name) => name === 'received.log');
        },
        { message: 'the temporary home to be removed' },
      );
      expect(await readFile(cache).catch(() => 'absent')).toBe('absent');
    });
  },
);

await scenario(
  'disconnecting with a turn running ends the turn once, the child, and the home',
  async ({ scratch }) => {
    await withTemporaryDirectory(scratch, async () => {
      const turns = createCodexActiveTurns();
      const clients: CodexAppServerClient[] = [];
      const lifecycle = createCodexHostLifecycle({
        home: join(scratch, 'codex-home'),
        identify: async () => identity,
        turns,
        connect: async () => {
          const { client } = await startFakeClient({ credential });
          clients.push(client);
          return client;
        },
      });
      const client = await lifecycle.connect();
      const thread = await client.startThread();
      const turn = await thread.startTurn('hold');
      const tracked = turns.track(turn);
      const pid = client.processId;
      expect(turns.active(thread.id)).toHaveLength(1);

      await lifecycle.disconnect(async () => 'stopped');

      expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'disconnected' });
      expect(turns.active()).toEqual([]);
      await waitUntil(() => !isAlive(pid), { message: 'the child to be gone' });
      expect(await readdir(scratch)).toEqual([]);
      expect(lifecycle.liveConnections).toBe(0);
    });
  },
);

await scenario(
  'a turn whose child exits resumes its original thread on a new client and ends when the server has no such turn',
  async ({ scratch }) => {
    const home = join(scratch, 'home');
    await mkdir(home);
    const log = join(scratch, 'received.log');
    const turns = createCodexActiveTurns();
    const { client: first } = await startFakeClient({ codexHome: home, credential, logPath: log });
    const thread = await first.startThread();
    const turn = await thread.startTurn('hold');
    const tracked = turns.track(turn);
    const pid = first.processId;
    expect(await rejectionOf(first.request('fake/exit'))).toBeInstanceOf(CodexProcessExitedError);
    await waitUntil(() => !isAlive(pid), { message: 'the first child to be gone' });
    await waitUntil(() => turns.active(thread.id).length === 1, {
      message: 'the turn to be listed',
    });

    const { client: second } = await startFakeClient({
      codexHome: home,
      credential,
      logPath: log,
    });
    try {
      await turns.recover(second);
      expect(await tracked.settled).toMatchObject({ kind: 'ended', reason: 'not-resumable' });
      expect(await logOf(log)).toContain('thread/resume');
      expect(second.processId).not.toBe(pid);
    } finally {
      await second.close();
      await first.close();
    }
    const kept = await readdir(home);
    expect(kept.toSorted()).toEqual(['rollouts', 'threads']);
  },
);

await scenario(
  'a clean host imports the helpers: they use only this package and node built-ins',
  async ({ scratch }) => {
    const names = await readdir(import.meta.dirname);
    const sources = names.filter(
      (name) => name.startsWith('host-') && name.endsWith('.ts') && !name.endsWith('.test.ts'),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const text = await readFile(join(import.meta.dirname, name), 'utf8');
      const specifiers = [...text.matchAll(/(?:from|import\()\s*'([^']+)'/gu)].map(
        (match) => match[1] ?? '',
      );
      for (const specifier of specifiers) {
        expect(specifier.startsWith('./') || specifier.startsWith('node:')).toBe(true);
      }
    }
    // A fresh process in an empty directory loads the entry and runs a helper that spawns nothing.
    const entry = join(import.meta.dirname, 'index.ts');
    const probe = [
      `const host = await import(${JSON.stringify(entry)});`,
      `const located = await host.locateCodexExecutable({ candidates: [${JSON.stringify(join(scratch, 'absent-codex'))}] });`,
      'process.stdout.write(JSON.stringify([located.status, typeof host.createCodexHostLifecycle]));',
    ].join('\n');
    const child = await runWithHangGuard([process.execPath, '-e', probe], { cwd: scratch });
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe('["missing","function"]');
  },
);

reportScenarios();
