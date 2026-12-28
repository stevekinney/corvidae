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

test('recognizes the server losing a metrics trailer to a closed stream while Workers run', () => {
  const trailer =
    'time=2026-12-14T21:14:20.212 level=ERROR msg="unable to add metrics baggage to gRPC trailer" error="rpc error: code = Internal desc = transport: SendHeader called multiple times"';
  const otherCause = trailer.replace(
    'transport: SendHeader called multiple times',
    'grpc: failed to fetch the stream from the context',
  );
  const workerError = '2026-12-14T21:14:20.212Z [ERROR] Worker failed';
  expect(
    temporalDiagnostics(
      developmentServerReady + [trailer, trailer].join('\n') + closingDevelopmentServer,
    ),
  ).toEqual({ startup: '', worker: '', teardown: '' });
  expect(
    temporalDiagnostics(
      trailer +
        developmentServerReady +
        [trailer, otherCause, workerError].join('\n') +
        closingDevelopmentServer +
        trailer,
    ),
  ).toEqual({ startup: trailer, worker: otherCause + '\n' + workerError, teardown: trailer });
});

// The line as the server logged it in CI: the SDK's readiness check asked before the frontend was up.
const unhealthyFrontend =
  'time=2026-12-23T20:08:00.572 level=ERROR msg="service failures" operation=GetSystemInfo grpc_code=Unavailable error="Frontend is not healthy yet"';

test('recognizes a readiness check refused while the server starts', () => {
  expect(
    temporalDiagnostics(
      [unhealthyFrontend, unhealthyFrontend].join('\n') +
        developmentServerReady +
        closingDevelopmentServer,
    ),
  ).toEqual({ startup: '', worker: '', teardown: '' });
});

test('keeps the same refusal once the server is ready', () => {
  expect(
    temporalDiagnostics(
      developmentServerReady + unhealthyFrontend + closingDevelopmentServer + unhealthyFrontend,
    ),
  ).toEqual({ startup: '', worker: unhealthyFrontend, teardown: unhealthyFrontend });
});

// The line as the server logged it in CI: its own worker dialled before the frontend was up.
const earlyWorkerDial =
  'time=2026-12-27T22:47:09.242 level=WARN msg="error creating sdk client" service=worker error="failed reaching server: Frontend is not healthy yet"';

test('recognizes the server’s own worker dialling before the frontend is healthy', () => {
  expect(
    temporalDiagnostics(
      [earlyWorkerDial, earlyWorkerDial].join('\n') +
        developmentServerReady +
        closingDevelopmentServer,
    ),
  ).toEqual({ startup: '', worker: '', teardown: '' });
});

test('keeps the same worker dial warning once the server is ready', () => {
  expect(
    temporalDiagnostics(
      developmentServerReady + earlyWorkerDial + closingDevelopmentServer + earlyWorkerDial,
    ),
  ).toEqual({ startup: '', worker: earlyWorkerDial, teardown: earlyWorkerDial });
});

test.each([
  ['level', 'level=WARN', 'level=ERROR'],
  ['message', 'error creating sdk client', 'error creating sdk worker'],
  ['service', 'service=worker', 'service=history'],
  ['error', 'Frontend is not healthy yet', 'connection refused'],
])('keeps a startup dial warning with another %s', (_field, expected, other) => {
  const line = earlyWorkerDial.replace(expected, other);
  expect(
    temporalDiagnostics(line + developmentServerReady + closingDevelopmentServer),
  ).toMatchObject({ startup: line });
});

test.each([
  ['operation', 'operation=GetSystemInfo', 'operation=DescribeNamespace'],
  ['code', 'grpc_code=Unavailable', 'grpc_code=Internal'],
  ['error', 'Frontend is not healthy yet', 'Persistence is not healthy'],
])('keeps a startup refusal with another %s', (_field, expected, other) => {
  const line = unhealthyFrontend.replace(expected, other);
  expect(
    temporalDiagnostics(line + developmentServerReady + closingDevelopmentServer),
  ).toMatchObject({ startup: line });
});
