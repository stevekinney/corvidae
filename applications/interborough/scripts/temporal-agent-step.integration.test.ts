import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { outcomeOf, rethrow, runWithHangGuard } from '@lostgradient/testing';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { expect, test } from 'bun:test';

const scenario = await outcomeOf(async () => {
  const node = await resolveNativeNode();
  const bundle = await bundleForNode([join(import.meta.dir, 'temporal-agent-step', 'scenario.ts')]);
  try {
    const [entry] = bundle.files;
    if (entry === undefined) throw new Error('The Node Worker fixture did not build.');
    const result = await runWithHangGuard([
      node,
      entry,
      join(import.meta.dir, 'temporal-agent-step', 'workflow.ts'),
    ]);
    const [workerDiagnostics, teardownDiagnostics] = result.stderr
      .toString()
      .split('\nClosing the Temporal development server.\n');
    // Temporal Server 1.32.3 can report a queue reader's lost shard during shutdown.
    // Only recognize that server message once the Worker and replay have finished.
    const unexpectedTeardownDiagnostics = teardownDiagnostics
      ?.split('\n')
      .filter(
        (line) =>
          line !== '' &&
          !/^time=\S+ level=ERROR msg="Queue reader unable to retrieve tasks" .* error="shard status unknown"$/.test(
            line,
          ),
      );
    expect({ exitCode: result.exitCode, workerDiagnostics, unexpectedTeardownDiagnostics }).toEqual(
      {
        exitCode: 0,
        workerDiagnostics: '',
        unexpectedTeardownDiagnostics: [],
      },
    );
  } finally {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

test('runs and replays real agent steps on an ordinary Temporal development server', () => {
  rethrow(scenario);
});
