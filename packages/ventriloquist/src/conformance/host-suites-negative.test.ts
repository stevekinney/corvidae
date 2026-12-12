import { describe, expect, test } from 'bun:test';

import {
  describeCompatibility,
  describeEnvironmentVerifier,
  describeInterruption,
  describeProcessBackend,
  describeSessionRecordStore,
  type ProcessBackendSubject,
} from '../conformance.ts';
import {
  ReferenceStore,
  failedIds,
  runRegistered,
  scriptedProcess,
  scriptedSubject,
  type StoreFault,
} from './host-suites.test-support.ts';

const referenceStore =
  (fault?: StoreFault) =>
  ({ retainPerSubject }: { retainPerSubject: number }): ReferenceStore =>
    new ReferenceStore(retainPerSubject, fault);

const ACCEPTED = 'environment/accepted@sha256:1';
const REJECTED = 'environment/rejected@sha256:2';

/** Run the suite and expect exactly the named rule to fail, with its id in the failure message. */
async function expectOnlyFailure(
  register: Parameters<typeof runRegistered>[0],
  id: string,
): Promise<void> {
  const outcomes = await runRegistered(register);
  expect(failedIds(outcomes)).toEqual([id]);
  const failure = outcomes.find((outcome) => outcome.id === id)?.failure;
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain(`breaks rule ${id}:`);
  // Every other rule held, so the suite passes a conforming subject and fails only the broken one.
  expect(outcomes.length).toBeGreaterThan(1);
}

describe('each suite fails on the rule a deliberately broken implementation breaks', () => {
  test('a store whose finish overwrites fails SRS-2', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeSessionRecordStore(runner, { create: referenceStore('overwrite-finish') }),
      'SRS-2',
    );
  });

  test('a store that evicts a quarantine-holding record fails SRS-3', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeSessionRecordStore(runner, { create: referenceStore('evict-quarantine') }),
      'SRS-3',
    );
  });

  test('a store whose attest ignores the generation fails SRS-5', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeSessionRecordStore(runner, { create: referenceStore('ignore-generation') }),
      'SRS-5',
    );
  });

  test('a store whose attest answers ok and persists nothing fails SRS-5', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeSessionRecordStore(runner, { create: referenceStore('drop-attestation') }),
      'SRS-5',
    );
  });

  test('a store whose attest answers ok and persists nothing fails INT-7', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeInterruption(runner, {
          createStore: referenceStore('drop-attestation'),
          createBackend: (scenario, launch) => scriptedProcess(scenario, launch),
        }),
      'INT-7',
    );
  });

  test('a store that truncates a step artifact list fails INT-6', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeInterruption(runner, {
          createStore: referenceStore('truncate-artifacts'),
          createBackend: (scenario, launch) => scriptedProcess(scenario, launch),
        }),
      'INT-6',
    );
  });

  test('an exit reporter that rejects fails PB-1 and does not hang', async () => {
    const outcomes = await runRegistered((runner) =>
      describeProcessBackend(runner, {
        create: (scenario, launch) => {
          const process = scriptedProcess(scenario, launch);
          return {
            ...process,
            reportExitTo: async (receiver) => {
              await receiver.start();
              throw new Error('the reporter failed');
            },
          };
        },
      }),
    );
    expect(failedIds(outcomes)).toContain('PB-1');
  });

  test('a backend that reads its identity only after cleanup passes PB-4', async () => {
    const outcomes = await runRegistered((runner) =>
      describeProcessBackend(runner, {
        create: (scenario, launch) => {
          const process = scriptedProcess(scenario, launch);
          let cleaned = false;
          const cleanup = process.backend.cleanup.bind(process.backend);
          Object.assign(process.backend, {
            cleanup: async () => {
              const outcome = await cleanup();
              cleaned = true;
              return outcome;
            },
            processIdentity: () => {
              if (!cleaned) throw new Error('the identity is collected during cleanup');
              return {
                pid: 4242,
                pidStartedAt: 'Tue Dec  1 10:00:00 2026',
                processGroup: 4242,
                processGroupStartedAt: 'Tue Dec  1 10:00:01 2026',
              };
            },
          });
          return process;
        },
      }),
    );
    expect(failedIds(outcomes)).toEqual([]);
  });

  test('a store that drops steps on write fails CMP-2', async () => {
    await expectOnlyFailure(
      (runner) => describeCompatibility(runner, { createStore: referenceStore('drop-steps') }),
      'CMP-2',
    );
  });

  test('a backend whose heldEnvironment stays true fails PB-5', async () => {
    const subject: ProcessBackendSubject = scriptedSubject({
      reportsHeldEnvironment: true,
      fault: 'keep-environment',
    });
    await expectOnlyFailure((runner) => describeProcessBackend(runner, subject), 'PB-5');
  });

  test('a backend that starts despite an unsupported mount fails PB-3', async () => {
    const subject: ProcessBackendSubject = scriptedSubject({
      reportsHeldEnvironment: false,
      fault: 'start-despite-unsupported',
    });
    await expectOnlyFailure((runner) => describeProcessBackend(runner, subject), 'PB-3');
  });

  test('a backend that reports the launch environment as its identity fails INT-8', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeInterruption(runner, {
          createStore: referenceStore(),
          createBackend: (scenario, launch) =>
            scriptedProcess(scenario, launch, 'leak-environment-in-identity'),
        }),
      'INT-8',
    );
  });

  test('a verifier that accepts the rejected reference fails ENV-2', async () => {
    await expectOnlyFailure(
      (runner) =>
        describeEnvironmentVerifier(runner, {
          verify: () => true,
          acceptedRef: ACCEPTED,
          rejectedRef: REJECTED,
        }),
      'ENV-2',
    );
  });

  test('a conforming subject of each seam passes every rule it is given', async () => {
    const outcomes = await runRegistered((runner) => {
      describeInterruption(runner, {
        createStore: referenceStore(),
        createBackend: (scenario, launch) => scriptedProcess(scenario, launch),
      });
      describeEnvironmentVerifier(runner, {
        verify: (ref) => ref === ACCEPTED,
        acceptedRef: ACCEPTED,
        rejectedRef: REJECTED,
      });
    });
    expect(failedIds(outcomes)).toEqual([]);
    expect(outcomes).toHaveLength(11);
  });
});
