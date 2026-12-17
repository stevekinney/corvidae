import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

const scenario = await outcomeOf(async () => {
  const binary = await resolveNativeNode();
  const workflow = fileURLToPath(import.meta.resolve('@lostgradient/bureau/temporal/workflow'));
  // The bundled script runs from a temporary directory, so it takes the recorded history by path.
  const recordedHistory = join(
    import.meta.dir,
    'fixtures',
    'bureau-temporal-0.1.0-session-history.json',
  );
  const bundle = await bundleForNode([join(import.meta.dir, 'session-scenario.test-support.ts')]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
    const result = await runWithHangGuard([binary, entry, workflow, recordedHistory]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toContain('Bureau Temporal session verified.');
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('preserves owned Temporal sessions across whole steps, cancellation and replay', () => {
  rethrow(scenario);
});
