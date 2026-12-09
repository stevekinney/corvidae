import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

const scenario = await outcomeOf(async () => {
  const binary = await resolveNativeNode();
  const bundle = await bundleForNode([join(import.meta.dir, 'session-scenario.test-support.ts')]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
    const result = await runWithHangGuard([binary, entry, join(import.meta.dir, 'workflow.ts')]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toContain('Bureau Temporal session verified.');
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('preserves owned Temporal sessions across whole steps, cancellation and replay', () => {
  rethrow(scenario);
});
