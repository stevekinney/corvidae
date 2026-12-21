import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

let stdout = '';
let stderr = '';
let exitCode: number | null = null;
const observation = await outcomeOf(async () => {
  const binary = await resolveNativeNode();
  const workflowsPath = fileURLToPath(
    import.meta.resolve('@lostgradient/bureau/temporal/workflow'),
  );
  const bundle = await bundleForNode([join(import.meta.dir, 'agent-engine-scenario.ts')]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node comparison fixture did not build.');
    const result = await runWithHangGuard([binary, entry, workflowsPath]);
    stdout = result.stdout.toString();
    stderr = result.stderr.toString();
    exitCode = result.exitCode;
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('both durable engines meet the same owned session and cancellation expectations', () => {
  rethrow(observation);
  expect(exitCode, stderr).toBe(0);
  expect(stdout, stderr).toContain(
    'Matched owned mailbox and cancellation scenarios on Weft and Temporal.',
  );
});

test('delegates to a child agent the same on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched child-agent delegation on Weft and Temporal.');
});

test('holds a child-run dispatch for approval on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched a held child-run dispatch on Weft and Temporal.');
});

test('expires an approval the same on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched approval expiry on Weft and Temporal.');
});

test('refuses a guarded tool call on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched guardrail refusal on Weft and Temporal.');
});

test('publishes an owner-scoped artifact on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched owned artifact publication on Weft and Temporal.');
});

test('continues a context on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched continued context on Weft and Temporal.');
});

test('resumes an owner-approved human wait on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched human wait and resumption on Weft and Temporal.');
});

test('runs two occurrences of one schedule on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched repeating schedule on Weft and Temporal.');
});

test('recalls owner-scoped memory on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched owner memory recall on Weft and Temporal.');
});

test('lists an ordinary task for its owner on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched owned task listing on Weft and Temporal.');
});

test('retries a goal until the validator accepts on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched goal attempts on Weft and Temporal.');
});

test('executes only an approved tool on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched approval and denial on Weft and Temporal.');
});

test('cancels a child on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched canceled child on Weft and Temporal.');
});

test('recovers a committed tool receipt on both engines', () => {
  rethrow(observation);
  expect(stdout, stderr).toContain('Matched interrupted tool recovery on Weft and Temporal.');
});
