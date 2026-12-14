import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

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
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toContain(
      'Matched owned mailbox and cancellation scenarios on Weft and Temporal.',
    );
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('both durable engines meet the same owned session and cancellation expectations', () => {
  rethrow(observation);
});
