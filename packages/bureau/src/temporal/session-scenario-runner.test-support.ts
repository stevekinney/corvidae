/**
 * Runs a Bureau Temporal scenario in a native Node process, for the `session*.integration.test.ts`
 * files. Each file runs its own scenarios, so each finishes well inside the hang guard.
 */
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, ScenarioHangError, spawnWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect } from 'bun:test';

import {
  APPROVAL_VERIFIED,
  APPROVAL_WORKER_DONE,
  APPROVAL_WORKER_KILL,
  APPROVAL_WORKER_START,
} from './session-approval-protocol.test-support';

const workflow = fileURLToPath(import.meta.resolve('@lostgradient/bureau/temporal/workflow'));

/**
 * What a scenario wrote to stderr so far. A scenario that hangs never reaches its own assertion, so
 * the hang guard prints this instead: the step it was on and the condition it waited for.
 */
class Progress {
  #text = '';
  readonly #decoder = new TextDecoder();
  add(chunk: Uint8Array) {
    this.#text += this.#decoder.decode(chunk, { stream: true });
  }
  get text() {
    return this.#text;
  }
  async read(stream: ReadableStream<Uint8Array>) {
    for await (const chunk of stream) this.add(chunk);
    return this.#text;
  }
}

/** Runs `scenario`; a hang's outcome carries what the scenario wrote before its guard fired. */
async function guarded(name: string, progress: Progress, scenario: () => Promise<void>) {
  const outcome = await outcomeOf(scenario);
  if (outcome instanceof ScenarioHangError) {
    outcome.message += `. ${name} wrote, before it hung:\n${progress.text}`;
  }
  return outcome;
}

/** Runs one Node Worker scenario; its outcome holds what failed, or undefined once it passed. */
export function scenarioOutcome(file: string, verified: string, ...extra: string[]) {
  const progress = new Progress();
  return guarded(file, progress, async () => {
    const binary = await resolveNativeNode();
    const bundle = await bundleForNode([join(import.meta.dir, file)]);
    try {
      const [entry] = bundle.files;
      if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
      const child = spawnWithHangGuard([binary, entry, workflow, ...extra], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        progress.read(child.stderr),
        child.exited,
      ]);
      expect(child.exitCode, stderr).toBe(0);
      expect(stdout).toContain(verified);
    } finally {
      await rm(bundle.directory, { recursive: true, force: true });
    }
  });
}

/**
 * Runs a scenario that asks for Worker processes: the tool-approval scenario (COR-3182) or the
 * approval-expiry scenario (COR-3183). It asks for a Worker in a process of its own, or for the
 * last one to be killed by SIGKILL, and this answers once that is done. Its outcome holds what
 * failed, and `verified` the names of the tests the scenario verified once it printed `finished`.
 */
export async function workerScenarioOutcome(
  name: string,
  finished: string,
  ...extra: string[]
): Promise<{ outcome: unknown; verified: string[] }> {
  return workerScenarioOutcomeOn('session-approval-worker', name, finished, ...extra);
}

/**
 * Runs a scenario as {@link workerScenarioOutcome} does, whose Worker processes run the support
 * file `worker`: the child-agent scenario's Workflow Worker (COR-3187), for one.
 */
export async function workerScenarioOutcomeOn(
  worker: string,
  name: string,
  finished: string,
  ...extra: string[]
): Promise<{ outcome: unknown; verified: string[] }> {
  const progress = new Progress();
  let verified: string[] = [];
  const outcome = await guarded(name, progress, async () => {
    verified = await runWorkerScenario(worker, name, finished, progress, extra);
  });
  return { outcome, verified };
}

async function runWorkerScenario(
  worker: string,
  name: string,
  finished: string,
  progress: Progress,
  extra: readonly string[],
): Promise<string[]> {
  const binary = await resolveNativeNode();
  const bundle = await bundleForNode([
    join(import.meta.dir, `${name}.test-support.ts`),
    join(import.meta.dir, `${worker}.test-support.ts`),
  ]);
  const workers: ReturnType<typeof spawnWithHangGuard>[] = [];
  try {
    const built = (name: string) => {
      const file = bundle.files.find((path) => basename(path).startsWith(`${name}-`));
      if (file === undefined) throw new Error(`The ${name} fixture did not build.`);
      return file;
    };
    const scenario = spawnWithHangGuard(
      [binary, built(`${name}.test-support`), workflow, ...extra],
      {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const diagnostics = progress.read(scenario.stderr);
    const decoder = new TextDecoder();
    let pending = '';
    let output = '';
    const answer = () => {
      void scenario.stdin.write(`${APPROVAL_WORKER_DONE}\n`);
      void scenario.stdin.flush();
    };
    try {
      for await (const chunk of scenario.stdout) {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          output += `${line}\n`;
          if (line.startsWith(APPROVAL_WORKER_START)) {
            const workerArguments = JSON.parse(
              line.slice(APPROVAL_WORKER_START.length),
            ) as string[];
            workers.push(
              spawnWithHangGuard([binary, built(`${worker}.test-support`), ...workerArguments], {
                stdin: 'pipe',
                stdout: 'ignore',
                stderr: 'pipe',
              }),
            );
            answer();
          } else if (line === APPROVAL_WORKER_KILL) {
            const worker = workers.at(-1);
            if (worker === undefined) throw new Error('The scenario asked to kill no Worker.');
            worker.kill('SIGKILL');
            await worker.exited;
            expect(worker.signalCode).toBe('SIGKILL');
            answer();
          }
        }
      }
    } catch (error) {
      // The scenario waits on the answer it will now never get.
      scenario.kill();
      await scenario.exited;
      throw error;
    }
    await scenario.exited;
    void scenario.stdin.end();
    expect(scenario.exitCode, await diagnostics).toBe(0);
    expect(output).toContain(finished);
    return output
      .split('\n')
      .filter((line) => line.startsWith(APPROVAL_VERIFIED))
      .map((line) => line.slice(APPROVAL_VERIFIED.length));
  } finally {
    for (const worker of workers) {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
      await worker.exited;
    }
    await rm(bundle.directory, { recursive: true, force: true });
  }
}
