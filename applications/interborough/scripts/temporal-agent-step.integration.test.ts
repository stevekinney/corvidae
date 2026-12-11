import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';
import { temporalDiagnostics } from './temporal-agent-step/diagnostics';

const scenario = await outcomeOf(async () => {
  const node = await resolveNativeNode();
  const source = join(import.meta.dir, 'temporal-agent-step');
  const bundle = await bundleForNode([
    join(source, 'scenario.ts'),
    join(source, 'failure-worker.ts'),
  ]);
  try {
    const [entry, child] = bundle.files;
    if (entry === undefined || child === undefined) {
      throw new Error('The Node Worker fixtures did not build.');
    }
    const result = await runWithHangGuard([
      node,
      '--trace-deprecation',
      entry,
      join(source, 'workflow.ts'),
      child,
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

test('runs, continues and recovers real agent steps on an ordinary Temporal server', () => {
  rethrow(scenario);
});
