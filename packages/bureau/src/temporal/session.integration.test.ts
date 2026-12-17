import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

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

const [scenario, guardrails, memory, contexts, goals] = await Promise.all([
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
]);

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
