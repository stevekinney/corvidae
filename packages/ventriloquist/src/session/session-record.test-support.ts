import type {
  CleanupAttestation,
  ExecutionKey,
  ProcessIdentity,
  SessionClosed,
  SessionRecord,
  SessionStarted,
} from './session-record.ts';

export const SESSION_ONE = '0b6f0c3e-8a1d-4c55-9a64-2f6e9b7d1c10';
export const SESSION_TWO = '6d9d9a52-3a1e-4f67-8f7b-0c0f2f0c5e11';
export const SESSION_THREE = '3f9a1b2c-5d4e-4f60-8a7b-1c2d3e4f5a6b';
export const TIMESTAMP = '2026-12-11T10:00:00.000Z';

export function keyOf(
  sessionId = SESSION_ONE,
  subject = 'user-1',
  workspaceId = 'workspace-1',
): ExecutionKey {
  return { workspaceId, subject, sessionId };
}

export function identity(overrides: Partial<ProcessIdentity> = {}): ProcessIdentity {
  return {
    pid: 4242,
    pidStartedAt: 'Thu Dec 11 10:00:00 2026',
    processGroup: 4242,
    processGroupStartedAt: 'Thu Dec 11 10:00:00 2026',
    ...overrides,
  };
}

export function started(overrides: Partial<SessionStarted> = {}): SessionStarted {
  return {
    mode: 'pty',
    profileId: 'shell',
    dimensions: { columns: 80, rows: 24 },
    grant: 'interactive',
    startedAt: TIMESTAMP,
    ...overrides,
  };
}

export function closed(overrides: Partial<SessionClosed> = {}): SessionClosed {
  return {
    cause: 'process-exit',
    process: { kind: 'exited', exitCode: 0, signal: null },
    cleanup: 'complete',
    drain: { state: 'drained', unavailableBytes: 0 },
    quarantined: false,
    closedAt: '2026-12-11T10:05:00.000Z',
    ...overrides,
  };
}

/** A closed phase whose cleanup did not complete, so the slot it ended is quarantined. */
export function quarantinedClose(cleanup: 'incomplete' | 'unknown' = 'unknown'): SessionClosed {
  return closed({ cause: 'host-stop', cleanup, quarantined: true });
}

export function attestation(overrides: Partial<CleanupAttestation> = {}): CleanupAttestation {
  return {
    sessionId: SESSION_ONE,
    attachmentGeneration: null,
    processIdentity: identity(),
    observedChecks: ['the process group is empty'],
    authority: 'operator',
    attestedAt: '2026-12-11T11:00:00.000Z',
    ...overrides,
  };
}

export function recordOf(
  sessionId = SESSION_ONE,
  phases: {
    readonly closed?: SessionClosed;
    readonly attested?: readonly CleanupAttestation[];
  } = {},
): SessionRecord {
  return {
    version: 1,
    key: keyOf(sessionId),
    started: started(),
    ...(phases.closed === undefined ? {} : { closed: phases.closed }),
    ...(phases.attested === undefined ? {} : { attested: phases.attested }),
  };
}
