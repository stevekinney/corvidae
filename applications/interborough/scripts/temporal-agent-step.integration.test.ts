import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';
import { temporalDiagnostics } from './temporal-agent-step/diagnostics';

const scenario = await outcomeOf(async () => {
  const node = await resolveNativeNode();
  const bundle = await bundleForNode([join(import.meta.dir, 'temporal-agent-step', 'scenario.ts')]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
    const result = await runWithHangGuard([
      node,
      '--trace-deprecation',
      entry,
      join(import.meta.dir, 'temporal-agent-step', 'workflow.ts'),
    ]);
    expect({ exitCode: result.exitCode, ...temporalDiagnostics(result.stderr.toString()) }).toEqual(
      {
        exitCode: 0,
        startup: '',
        worker: '',
        teardown: '',
      },
    );
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('runs and replays real agent steps and lifecycle commands on an ordinary Temporal server', () => {
  rethrow(scenario);
});
