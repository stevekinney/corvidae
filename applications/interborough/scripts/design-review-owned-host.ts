/**
 * The host a narrow design-review capture owns for its whole run (COR-2910). `captureDesignReview`
 * starts it once through `CaptureEnvironment.ownHost`, observes the fixtures the witnesses declare
 * on it, hands its variables to every case so each Playwright launch uses it instead of building and
 * booting another, and stops it when the run ends, however the run ends.
 *
 * It starts what a single gated launch starts (`run-gated-browser-suite.ts`): build this checkout,
 * verify the build serves this tree, then run the end-to-end server (`tests/e2e/e2e-server.ts`) on
 * the capture's port block and wait for the line it prints once every fixture host has settled.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';

import { HANG_GUARD_MILLISECONDS } from '../../../testing/testing/src/hang-guard.ts';
import { readSourceInfo, UNKNOWN_COMMIT } from '../src/host/build-info.ts';
import { serveProblem } from '../src/host/supervisor.ts';
import { buildApplication } from './build.ts';
import type { OwnedHost } from './design-review-capture.ts';
import { fixtureOrigin } from './design-review-fixtures.ts';
import { endToEndPort } from './environment-configuration.ts';

const applicationDirectory = resolvePath(import.meta.dirname, '..');

/** The line the end-to-end server prints once the host and every fixture it seeds are ready. */
const READY_LINE = /Interborough E2E host listening/;

/** How long a stopping host has to remove its scratch directory before it is killed (`playwright.config.ts`). */
const GRACEFUL_SHUTDOWN_MILLISECONDS = 10_000;

/**
 * Waits for `pattern` in the child's output, or fails when it exits first or the hang guard passes.
 * The child keeps writing to this pipe for as long as it runs, so the reader keeps draining it after
 * the line arrives: a pipe nobody reads is a closed pipe, and the next write ends the server (EPIPE).
 */
export async function waitForReady(
  child: Bun.Subprocess<'ignore', 'pipe', 'inherit'>,
  pattern: RegExp,
): Promise<void> {
  const decoder = new TextDecoder();
  const reader = child.stdout.getReader();
  let seen = '';
  let announce: (ready: boolean) => void = () => {};
  const ready = new Promise<boolean>((resolve) => {
    announce = resolve;
  });
  void (async () => {
    let announced = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (announced) continue;
      seen = (seen + decoder.decode(value, { stream: true })).slice(-4096);
      if (pattern.test(seen)) {
        announced = true;
        announce(true);
      }
    }
    announce(false);
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'expired'>((resolve) => {
    timer = setTimeout(() => resolve('expired'), HANG_GUARD_MILLISECONDS);
  });
  try {
    const outcome = await Promise.race([ready, expired]);
    if (outcome === 'expired') {
      throw new Error('The owned end-to-end host was not ready within the hang guard.');
    }
    if (!outcome) throw new Error('The owned end-to-end host exited before it was ready.');
  } finally {
    clearTimeout(timer);
  }
}

/** Builds this checkout and starts the end-to-end host on the capture's port block. */
export async function startOwnedHost(): Promise<OwnedHost> {
  const port = endToEndPort();
  const source = readSourceInfo(applicationDirectory);
  if (source.commit === UNKNOWN_COMMIT) throw new Error('Cannot identify the capture checkout.');
  const buildDirectory = await mkdtemp(join(tmpdir(), 'interborough-owned-host-build-'));
  let child: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | undefined;
  /** Stops the running server, letting it remove the scratch directory (its homes) it seeded. */
  const stopServer = async (): Promise<void> => {
    const running = child;
    child = undefined;
    if (running !== undefined && running.exitCode === null) {
      running.kill('SIGTERM');
      const graceful = await Promise.race([
        running.exited.then(() => true),
        Bun.sleep(GRACEFUL_SHUTDOWN_MILLISECONDS).then(() => false),
      ]);
      if (!graceful) {
        running.kill('SIGKILL');
        await running.exited;
      }
    }
  };
  /** Starts the server on the one build, with every fixture home seeded anew. */
  const startServer = async (): Promise<void> => {
    child = Bun.spawn(['bun', 'tests/e2e/e2e-server.ts'], {
      cwd: applicationDirectory,
      env: {
        ...process.env,
        INTERBOROUGH_E2E_PORT: String(port),
        INTERBOROUGH_E2E_BUILD_DIRECTORY: buildDirectory,
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
    });
    await waitForReady(child, READY_LINE);
  };
  const release = async (): Promise<void> => {
    await stopServer();
    await rm(buildDirectory, { recursive: true, force: true });
  };
  try {
    await buildApplication({ outdir: buildDirectory, source });
    const problem = serveProblem(buildDirectory, applicationDirectory);
    if (problem !== undefined) throw new Error(problem);
    await startServer();
  } catch (error) {
    await release();
    throw error;
  }
  return {
    variables: {
      INTERBOROUGH_E2E_PORT: String(port),
      INTERBOROUGH_E2E_OWNED_HOST: '1',
    },
    async fetchJson(world, path) {
      const response = await fetch(new URL(path, fixtureOrigin(world, port)));
      if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`);
      return response.json();
    },
    // The fixture state lives in the server's own homes (a case can connect a provider, create an
    // agent, start a chat), and the server seeds them only at startup. Starting it again on the
    // same build restores all of them at once; the build is the slow part and is kept.
    async restart() {
      await stopServer();
      await startServer();
    },
    stop: release,
  };
}
