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
