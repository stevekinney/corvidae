import type { CheckpointDescriptor } from '../session/checkpoint-descriptor.ts';
import { CHECKPOINT_DESCRIPTOR_VERSION } from '../session/checkpoint-descriptor.ts';
import { SESSION_RECORD_VERSION, type SessionRecord } from '../session/session-record.ts';

/** Freeze a sample and everything inside it, so a host that mutates one cannot change what the next reads. */
function frozen<Value extends object>(value: Value): Value {
  for (const inner of Object.values(value)) {
    if (typeof inner === 'object' && inner !== null) frozen(inner);
  }
  return Object.freeze(value);
}

const FIXTURE_WORKSPACE = 'workspace-compatibility';
const FIXTURE_SUBJECT = 'subject-compatibility';

/**
 * A version 1 record in the shape written before COR-3095: its `closed` phase has no `usage`,
 * `steps` or `environmentRef`. A store that is upgraded must still hold, return and re-serve it
 * unchanged, because records outlive the code that wrote them.
 */
export const PRE_USAGE_RECORD_FIXTURE: SessionRecord = frozen({
  version: SESSION_RECORD_VERSION,
  key: {
    workspaceId: FIXTURE_WORKSPACE,
    subject: FIXTURE_SUBJECT,
    sessionId: '2f1c8e4a-6b3d-4f10-9a52-7d0e1c3b5a01',
  },
  started: {
    mode: 'pty',
    profileId: 'shell',
    dimensions: { columns: 80, rows: 24 },
    grant: 'interactive',
    startedAt: '2026-11-20T09:00:00.000Z',
  },
  closed: {
    cause: 'process-exit',
    process: { kind: 'exited', exitCode: 0, signal: null },
    cleanup: 'complete',
    drain: { state: 'drained', unavailableBytes: 0 },
    quarantined: false,
    closedAt: '2026-11-20T09:00:05.000Z',
  },
});

/**
 * A version 1 record that carries every optional field the schema names: `hostIncarnation` and
 * `environmentRef` on `started`; `startFailureCode`, `processIdentity`, `usage`, `steps` (with
 * artifact references) and `environmentRef` on `closed`; and an attestation. It checks that a
 * store keeps each field, not that the combination is one a real session would write.
 */
export const FULL_RECORD_FIXTURE: SessionRecord = frozen({
  version: SESSION_RECORD_VERSION,
  key: {
    workspaceId: FIXTURE_WORKSPACE,
    subject: FIXTURE_SUBJECT,
    sessionId: '9c4d7b20-35e8-4a6f-8b1e-0f2a6d8c4e02',
  },
  started: {
    mode: 'pipe',
    profileId: 'build',
    dimensions: { columns: 120, rows: 40 },
    grant: 'read-only',
    startedAt: '2026-12-01T10:00:00.000Z',
    hostIncarnation: 'host-incarnation-1',
    environmentRef: 'registry.example/environments/build@sha256:0123456789abcdef',
  },
  closed: {
    cause: 'deadline-exceeded',
    process: { kind: 'failed', reason: 'start-rejected' },
    cleanup: 'incomplete',
    drain: { state: 'truncated', unavailableBytes: 12 },
    quarantined: true,
    closedAt: '2026-12-01T10:00:30.000Z',
    startFailureCode: 'spawn-failed',
    processIdentity: {
      pid: 4242,
      pidStartedAt: 'Tue Dec  1 10:00:01 2026',
      processGroup: 4242,
      processGroupStartedAt: 'Tue Dec  1 10:00:01 2026',
    },
    usage: {
      wallClockMilliseconds: 30_000,
      outputBytes: 2048,
      cpuMilliseconds: 1500,
      peakMemoryBytes: 104_857_600,
    },
    steps: [
      {
        name: 'capture-logs',
        outcome: 'complete',
        artifacts: ['logs/session.txt', 'logs/build.txt'],
      },
      { name: 'release-mount', outcome: 'incomplete' },
    ],
    environmentRef: 'registry.example/environments/build@sha256:0123456789abcdef',
  },
  attested: [
    {
      sessionId: '9c4d7b20-35e8-4a6f-8b1e-0f2a6d8c4e02',
      attachmentGeneration: null,
      processIdentity: null,
      observedChecks: ['the process group is empty', 'the mount is released'],
      authority: 'operator-on-call',
      attestedAt: '2026-12-01T10:05:00.000Z',
    },
  ],
});

/**
 * A version 1 `CheckpointDescriptor`: the environment the producing session ran in, which session
 * produced it, and opaque references to the state the host serialized. A host persists it as JSON.
 */
export const CHECKPOINT_DESCRIPTOR_FIXTURE: CheckpointDescriptor = frozen({
  version: CHECKPOINT_DESCRIPTOR_VERSION,
  environmentRef: 'registry.example/environments/build@sha256:0123456789abcdef',
  key: {
    workspaceId: FIXTURE_WORKSPACE,
    subject: FIXTURE_SUBJECT,
    sessionId: '9c4d7b20-35e8-4a6f-8b1e-0f2a6d8c4e02',
  },
  artifacts: ['checkpoints/workspace-state.tar', 'checkpoints/application-state.json'],
});
