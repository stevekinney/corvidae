import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, spawnWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

import { CRASH_WORKER_KILLED, CRASH_WORKER_REQUEST } from './step-retry-protocol.test-support';

const workflow = fileURLToPath(import.meta.resolve('@lostgradient/bureau/temporal/workflow'));

/**
 * Runs the Node scenario. When it asks for its crashing Worker, starts that Worker in its own
 * process, waits for it to die by SIGKILL at its crash points, and tells the scenario so.
 */
async function runCrashScenario() {
  const binary = await resolveNativeNode();
  const bundle = await bundleForNode([
    join(import.meta.dir, 'step-retry-scenario.test-support.ts'),
    join(import.meta.dir, 'step-retry-worker.test-support.ts'),
  ]);
  try {
    const built = (name: string) => {
      const file = bundle.files.find((path) => basename(path).startsWith(`${name}-`));
      if (file === undefined) throw new Error(`The ${name} fixture did not build.`);
      return file;
    };
    const scenario = spawnWithHangGuard(
      [binary, built('step-retry-scenario.test-support'), workflow],
      {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const diagnostics = new Response(scenario.stderr).text();
    const decoder = new TextDecoder();
    let output = '';
    let answered = false;
    try {
      for await (const chunk of scenario.stdout) {
        output += decoder.decode(chunk, { stream: true });
        // Only a whole line: the last piece may still be arriving.
        const request = answered
          ? undefined
          : output
              .split('\n')
              .slice(0, -1)
              .find((line) => line.startsWith(CRASH_WORKER_REQUEST));
        if (request === undefined) continue;
        answered = true;
        const workerArguments = JSON.parse(request.slice(CRASH_WORKER_REQUEST.length)) as string[];
        const worker = spawnWithHangGuard(
          [binary, built('step-retry-worker.test-support'), ...workerArguments],
          { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' },
        );
        const workerDiagnostics = new Response(worker.stderr).text();
        await worker.exited;
        void worker.stdin.end();
        expect(worker.signalCode, await workerDiagnostics).toBe('SIGKILL');
        void scenario.stdin.write(`${CRASH_WORKER_KILLED}\n`);
        void scenario.stdin.flush();
      }
    } catch (error) {
      // The scenario waits on the answer it will now never get.
      scenario.kill();
      await scenario.exited;
      throw error;
    }
    await scenario.exited;
    void scenario.stdin.end();
    expect(answered).toBe(true);
    expect(scenario.exitCode, await diagnostics).toBe(0);
    expect(output).toContain('Bureau Temporal step retries verified.');
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
}

// The processes run at module scope, off the per-test clock, under the shared hang guard.
const crashScenario = await outcomeOf(runCrashScenario);

test('repeats a step only where no tool effect can run twice, across a Worker that dies', () => {
  rethrow(crashScenario);
});
