import { expect, test } from 'bun:test';

import {
  closingDevelopmentServer,
  developmentServerReady,
  temporalDiagnostics,
} from './diagnostics';

const prefix = 'time=2026-01-01T00:00:00Z';
const clusterWarning = `${prefix} level=WARN msg="Cluster Id in Cluster Metadata config is not a valid uuid. Generating a new Cluster Id" component=metadata-initializer`;
const nodeWarning =
  '(node:10) [DEP0176] DeprecationWarning: fs.F_OK is deprecated, use fs.constants.F_OK instead';
const bundleStack =
  '    at Object.get [as F_OK] (/dependency/node_modules/@temporalio/worker/lib/workflow/bundler.js:6:60)';
const shardDiagnostic = `${prefix} level=ERROR msg="Queue reader unable to retrieve tasks" service=matching error="shard status unknown"`;

test('recognizes the upstream startup, SDK, and teardown diagnostics at their own phases', () => {
  const diagnostic =
    nodeWarning +
    '\n' +
    bundleStack +
    '\n    at WorkflowCodeBundler.createBundle (bundler.js:139:36)';
  expect(
    temporalDiagnostics(
      clusterWarning +
        developmentServerReady +
        diagnostic +
        closingDevelopmentServer +
        shardDiagnostic,
    ),
  ).toEqual({ startup: '', worker: '', teardown: '' });
});

test('keeps the same diagnostics when they signal a different fault or arrive outside their phase', () => {
  const unrelatedDeprecation =
    nodeWarning +
    '\n' +
    bundleStack.replace('@temporalio/worker/lib/workflow/bundler.js', 'local/worker.js');
  const stderr =
    shardDiagnostic +
    developmentServerReady +
    clusterWarning +
    '\n' +
    unrelatedDeprecation +
    closingDevelopmentServer +
    'Worker replay failed';
  expect(temporalDiagnostics(stderr)).toEqual({
    startup: shardDiagnostic,
    worker: clusterWarning + '\n' + unrelatedDeprecation,
    teardown: 'Worker replay failed',
  });
  expect(temporalDiagnostics(stderr + developmentServerReady + 'unreported error')).toMatchObject({
    unstructured: stderr + developmentServerReady + 'unreported error',
  });
});

test('recognizes local queue initialization while preserving the same faults after readiness', () => {
  const boot = ['outbound', 'visibility', 'transfer', 'timer'].map(
    (queue) =>
      `${prefix} level=ERROR msg="Queue reader unable to retrieve tasks" shard-id=1 address=127.0.0.1:60625 component=${queue}-queue-processor queue-reader-id=0 error="shard status unknown"`,
  );
  const workerFault = boot[0];
  const remoteFault = workerFault?.replace('127.0.0.1', '10.0.0.8');
  const stderr =
    [...boot, remoteFault].join('\n') +
    developmentServerReady +
    workerFault +
    closingDevelopmentServer;
  expect(temporalDiagnostics(stderr)).toEqual({
    startup: remoteFault,
    worker: workerFault,
    teardown: '',
  });
});

test('recognizes SDK bundler warnings from both the installed Worker and offline replay', () => {
  const installedWorker = nodeWarning + '\n' + bundleStack;
  const replayWorker =
    nodeWarning.replace('(node:10)', '(node:11)') +
    '\n' +
    bundleStack.replace('/dependency', '/checkout');
  const unexpected = 'Unexpected Worker diagnostic';
  expect(
    temporalDiagnostics(
      developmentServerReady +
        [installedWorker, unexpected, replayWorker].join('\n') +
        closingDevelopmentServer,
    ),
  ).toEqual({ startup: '', worker: unexpected, teardown: '' });
});
