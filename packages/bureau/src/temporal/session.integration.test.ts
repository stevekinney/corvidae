import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, runWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

import {
  APPROVAL_VERIFIED,
  APPROVAL_WORKER_DONE,
  APPROVAL_WORKER_KILL,
  APPROVAL_WORKER_START,
} from './session-approval-protocol.test-support';

const workflow = fileURLToPath(import.meta.resolve('@lostgradient/bureau/temporal/workflow'));

/** Runs one Node Worker scenario and checks that it reached its final line. */
async function runScenario(file: string, verified: string, ...extra: string[]) {
  const binary = await resolveNativeNode();
  const bundle = await bundleForNode([join(import.meta.dir, file)]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
    const result = await runWithHangGuard([binary, entry, workflow, ...extra]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toContain(verified);
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
}

/**
 * Runs a scenario that asks for Worker processes: the tool-approval scenario (COR-3182) or the
 * approval-expiry scenario (COR-3183). It asks for a Worker in a process of its own, or for the
 * last one to be killed by SIGKILL, and this answers once that is done. Returns the names of the
 * tests the scenario verified, once it printed `finished`.
 */
async function runWorkerScenario(name: string, finished: string): Promise<string[]> {
  const binary = await resolveNativeNode();
  const bundle = await bundleForNode([
    join(import.meta.dir, `${name}.test-support.ts`),
    join(import.meta.dir, 'session-approval-worker.test-support.ts'),
  ]);
  const workers: ReturnType<typeof spawnWithHangGuard>[] = [];
  try {
    const built = (name: string) => {
      const file = bundle.files.find((path) => basename(path).startsWith(`${name}-`));
      if (file === undefined) throw new Error(`The ${name} fixture did not build.`);
      return file;
    };
    const scenario = spawnWithHangGuard([binary, built(`${name}.test-support`), workflow], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const diagnostics = new Response(scenario.stderr).text();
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
              spawnWithHangGuard(
                [binary, built('session-approval-worker.test-support'), ...workerArguments],
                {
                  stdin: 'pipe',
                  stdout: 'ignore',
                  stderr: 'pipe',
                },
              ),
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

/** The tests the approval and expiry scenarios verified, once each ran. */
let approvalsVerified: string[] = [];
let expiryVerified: string[] = [];
let reviewsVerified: string[] = [];
let tasksVerified: string[] = [];
const [scenario, guardrails, memory, contexts, goals, approvals, expiry, reviews, tasks] =
  await Promise.all([
    // The bundled script runs from a temporary directory, so it takes the recorded history by path.
    outcomeOf(() =>
      runScenario(
        'session-scenario.test-support.ts',
        'Bureau Temporal session verified.',
        join(import.meta.dir, 'fixtures', 'bureau-temporal-0.1.0-session-history.json'),
      ),
    ),
    outcomeOf(() =>
      runScenario(
        'session-guardrails-scenario.test-support.ts',
        'Bureau Temporal guardrails verified.',
      ),
    ),
    outcomeOf(() =>
      runScenario('session-memory-scenario.test-support.ts', 'Bureau Temporal memory verified.'),
    ),
    outcomeOf(() =>
      runScenario('session-context-scenario.test-support.ts', 'Bureau Temporal contexts verified.'),
    ),
    outcomeOf(() =>
      runScenario('session-goal-scenario.test-support.ts', 'Bureau Temporal goals verified.'),
    ),
    outcomeOf(async () => {
      approvalsVerified = await runWorkerScenario(
        'session-approval-scenario',
        'Bureau Temporal approvals verified.',
      );
    }),
    outcomeOf(async () => {
      expiryVerified = await runWorkerScenario(
        'session-expiry-scenario',
        'Bureau Temporal approval expiry verified.',
      );
    }),
    outcomeOf(async () => {
      reviewsVerified = await runWorkerScenario(
        'session-reviews-scenario',
        'Bureau Temporal reviews verified.',
      );
    }),
    outcomeOf(async () => {
      tasksVerified = await runWorkerScenario(
        'session-tasks-scenario',
        'Bureau Temporal tasks verified.',
      );
    }),
  ]);

/** Passes once the tasks scenario verified the test of this name. */
function taskVerified(name: string) {
  rethrow(tasks);
  expect(tasksVerified).toContain(name);
}

/** Passes once the reviews scenario verified the test of this name. */
function reviewVerified(name: string) {
  rethrow(reviews);
  expect(reviewsVerified).toContain(name);
}

/** Passes once the approval scenario verified the test of this name. */
function approvalVerified(name: string) {
  rethrow(approvals);
  expect(approvalsVerified).toContain(name);
}

/** Passes once the expiry scenario verified the test of this name. */
function expiryVerifiedAs(name: string) {
  rethrow(expiry);
  expect(expiryVerified).toContain(name);
}

test('preserves owned Temporal sessions across whole steps, cancellation and replay', () => {
  rethrow(scenario);
});

test('applies the pinned revision, Worker policy and session taint to Temporal tool calls', () => {
  rethrow(guardrails);
});

test('recalls and remembers governed memory in the owner partition across Temporal sessions', () => {
  rethrow(memory);
});

test('continues, reads and changes an owned Temporal context as a Weft-backed Bureau does', () => {
  rethrow(contexts);
});

test('runs a goal across attempts on Temporal until its validator accepts or its limit ends it', () => {
  rethrow(goals);
});

for (const name of [
  'holds a Temporal tool call for approval and runs it once after the owner approves',
  'settles Temporal approval decisions as Weft does',
  'keeps a pending Temporal approval across a Worker restart',
  'carries session taint across a Temporal approval wait',
]) {
  test(name, () => approvalVerified(name));
}

for (const name of [
  'expires a held Temporal approval at its binding',
  'ends a Temporal Run whose approvals all expired',
  "keeps a Temporal approval's expiry across a Worker restart",
]) {
  test(name, () => expiryVerifiedAs(name));
}

for (const name of [
  'lists Temporal reviews through bureau.reviews',
  'decides a Temporal review through bureau.reviews',
  'keeps Temporal reviews with their owner',
  'leaves a decided or expired Temporal review out of the list',
  'lists Temporal reviews after a host restart',
]) {
  test(name, () => reviewVerified(name));
}

for (const name of [
  'lists Temporal sessions through bureau.tasks',
  'audits Temporal starts and review decisions',
  'keeps Temporal tasks with their owner',
  'lists Temporal tasks after a host restart',
  'continues a Temporal context through bureau.tasks.start',
  "keeps a Temporal decision's surface",
]) {
  test(name, () => taskVerified(name));
}
