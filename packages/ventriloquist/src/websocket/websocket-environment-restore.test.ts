import { describe, expect, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  parseCheckpointDescriptor,
  type CheckpointDescriptor,
} from '../session/checkpoint-descriptor.ts';
import { createDeferred } from '../session/fixtures/deferred.ts';
import { SESSION_ONE, SESSION_TWO, keyOf } from '../session/session-record.test-support.ts';
import type { SessionRecord } from '../session/session-record.ts';
import {
  restoreRig,
  turns,
  type RestoreRig,
  type RestoreRigOptions,
} from './environment-restore.test-support.ts';
import type { AuthorizationRequest, LaunchSnapshot } from './websocket-types.ts';
import { LAUNCH, scriptedProcess } from './websocket.test-support.ts';

const REF_A = 'registry.example/team/image@sha256:' + 'a'.repeat(64);
const REF_B = 'registry.example/team/image@sha256:' + 'b'.repeat(64);

function descriptorUnder(environmentRef: string): CheckpointDescriptor {
  return parseCheckpointDescriptor({
    version: 1,
    environmentRef,
    key: keyOf(SESSION_ONE, 'user-1', 'workspace-of-user-1'),
    artifacts: ['artifact://workspace/state-1'],
  });
}

/** The launch a host builds for a restore: the ref it asks for, and the checkpoint to restore. */
function restoreLaunch(environmentRef: string | undefined, restoreFrom: unknown): LaunchSnapshot {
  return {
    ...LAUNCH,
    ...(environmentRef === undefined ? {} : { environmentRef }),
    restoreFrom,
  } as LaunchSnapshot;
}

function restoreOf(
  environmentRef: string | undefined,
  descriptor: CheckpointDescriptor,
  options: Omit<RestoreRigOptions, 'launch'> = { verifyEnvironment: () => true },
): RestoreRig {
  return restoreRig({ ...options, launch: () => restoreLaunch(environmentRef, descriptor) });
}

/** What a refused restore leaves behind: no process made, no record, and the slot free for the next try. */
function expectNothingStarted(subject: RestoreRig): void {
  expect(subject.created).toEqual([]);
  expect(subject.store.begun).toEqual([]);
  expect(subject.store.finished).toEqual([]);
  expect(subject.slot('user-1').current).toBeUndefined();
}

describe('restoring a checkpoint under its environment (AC3)', () => {
  test('a ref the verifier accepts starts a new session recorded under the same ref', async () => {
    const descriptor = descriptorUnder(REF_A);
    const subject = restoreOf(REF_A, descriptor);
    const process = subject.queue(scriptedProcess());
    const connection = subject.client('user-1', SESSION_TWO);
    await connection.hello();
    expect(connection.closeCode).toBeUndefined();
    expect(subject.verified).toEqual([REF_A]);
    const session = subject.slot('user-1').current;
    expect(session?.sessionId).toBe(SESSION_TWO);
    expect(session?.sessionId).not.toBe(descriptor.key.sessionId);
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(record?.key.sessionId).toBe(SESSION_TWO);
    expect(record?.started.environmentRef).toBe(REF_A);
    expect(record?.closed?.environmentRef).toBe(REF_A);
    expect(subject.callsOf(process)).toContain('start');
  });

  test('the producing session is never resumed: its own identity is refused and its record stays as written', async () => {
    const subject = restoreOf(REF_A, descriptorUnder(REF_A));
    const first = subject.queue(scriptedProcess());
    await subject.client('user-1', SESSION_ONE).hello();
    await subject.finishSession(first);
    const second = subject.queue(scriptedProcess());
    const again = subject.client('user-1', SESSION_ONE);
    await again.hello();
    expect(again.closeCode).toBe(1008);
    expect(subject.callsOf(second)).not.toContain('start');
    const records = await subject.list();
    expect(records.map((record) => record.key.sessionId)).toEqual([SESSION_ONE]);
  });

  test('a ref the verifier rejects closes 1008 and starts nothing', async () => {
    const subject = restoreOf(REF_A, descriptorUnder(REF_A), { verifyEnvironment: () => false });
    subject.queue(scriptedProcess());
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1008);
    expect(subject.verified).toEqual([REF_A]);
    expectNothingStarted(subject);
  });

  test('an answer that is not exactly true refuses too', async () => {
    const answers: readonly (readonly [string, unknown])[] = [
      ['a string', 'yes'],
      ['a number', 1],
      ['an object', {}],
      ['undefined', undefined],
      ['null', null],
    ];
    for (const [label, answer] of answers) {
      const subject = restoreOf(REF_A, descriptorUnder(REF_A), {
        verifyEnvironment: () => answer as boolean,
      });
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode, label).toBe(1008);
      expectNothingStarted(subject);
    }
  });

  test('a missing ref refuses the restore before the verifier is asked', async () => {
    const subject = restoreOf(undefined, descriptorUnder(REF_A));
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1008);
    expect(subject.verified).toEqual([]);
    expectNothingStarted(subject);
  });

  test('a checkpoint whose ref differs from the one requested refuses the restore before the verifier is asked', async () => {
    const subject = restoreOf(REF_B, descriptorUnder(REF_A));
    const connection = subject.client();
    await connection.hello();
    expect(connection.closeCode).toBe(1008);
    expect(subject.verified).toEqual([]);
    expectNothingStarted(subject);
  });
});

describe('the gaps around the environment check (AC4)', () => {
  test('a verifier still deciding when begin would run holds it back, and its rejection then starts nothing', async () => {
    const decision = createDeferred<boolean>();
    const subject = restoreOf(REF_A, descriptorUnder(REF_A), {
      verifyEnvironment: () => decision.promise,
    });
    subject.queue(scriptedProcess());
    const connection = subject.client();
    const attaching = connection.hello();
    await waitUntil(() => subject.verified.length === 1, { message: 'the verifier call' });
    await turns();
    // Nothing exists while the host decides: no process, no slot, no `started` record.
    expectNothingStarted(subject);
    decision.resolve(false);
    await attaching;
    expect(connection.closeCode).toBe(1008);
    expectNothingStarted(subject);
  });

  test('a verifier that throws or rejects closes 1013 and starts nothing', async () => {
    const failures: readonly NonNullable<RestoreRigOptions['verifyEnvironment']>[] = [
      () => {
        throw new Error('registry offline');
      },
      () => Promise.reject(new Error('registry offline')),
    ];
    for (const verifyEnvironment of failures) {
      const subject = restoreOf(REF_A, descriptorUnder(REF_A), { verifyEnvironment });
      const connection = subject.client();
      await connection.hello();
      expect(connection.closeCode).toBe(1013);
      expect(subject.verified).toEqual([REF_A]);
      expectNothingStarted(subject);
    }
  });

  test('a verifier that resolves after the client has left starts nothing and leaves the slot free', async () => {
    const decision = createDeferred<boolean>();
    const subject = restoreOf(REF_A, descriptorUnder(REF_A), {
      verifyEnvironment: () => decision.promise,
    });
    subject.queue(scriptedProcess());
    const connection = subject.client();
    const attaching = connection.hello();
    await waitUntil(() => subject.verified.length === 1, { message: 'the verifier call' });
    await connection.leave();
    decision.resolve(true);
    await attaching;
    await turns();
    expectNothingStarted(subject);
    expect(connection.closeCode).toBeUndefined();
    // A later restore by the same subject is admitted.
    const retry = restoreOf(REF_A, descriptorUnder(REF_A));
    retry.queue(scriptedProcess());
    await retry.client('user-1', SESSION_TWO).hello();
    expect(retry.slot('user-1').current?.sessionId).toBe(SESSION_TWO);
  });

  test('a begin that fails starts nothing, writes no closed record, and a second restore then succeeds', async () => {
    const subject = restoreOf(REF_A, descriptorUnder(REF_A));
    const refused = subject.queue(scriptedProcess());
    subject.store.failBegin = new Error('disk full');
    const connection = subject.client('user-1', SESSION_TWO);
    await connection.hello();
    expect(connection.closeCode).toBe(1013);
    expect(subject.verified).toEqual([REF_A]);
    expect(subject.callsOf(refused)).not.toContain('start');
    await subject.server.retryRecordWrites();
    expect(subject.store.finished).toEqual([]);
    expect(await subject.list()).toEqual([]);
    const process = subject.queue(scriptedProcess());
    const retry = subject.client('user-1', SESSION_ONE);
    await retry.hello();
    expect(retry.closeCode).toBeUndefined();
    await subject.finishSession(process);
    const [record] = await subject.list();
    expect(record?.started.environmentRef).toBe(REF_A);
  });

  test("two restores of one checkpoint by one subject race for its slot: one starts, the other is refused and starts nothing (single use across subjects is the host's)", async () => {
    const decision = createDeferred<boolean>();
    const subject = restoreOf(REF_A, descriptorUnder(REF_A), {
      verifyEnvironment: () => decision.promise,
    });
    const first = subject.queue(scriptedProcess());
    const second = subject.queue(scriptedProcess());
    const one = subject.client('user-1', SESSION_ONE);
    const two = subject.client('user-1', SESSION_TWO);
    const attaching = Promise.all([one.hello(), two.hello()]);
    await waitUntil(() => subject.verified.length === 2, { message: 'both verifier calls' });
    decision.resolve(true);
    await attaching;
    const codes = [one.closeCode, two.closeCode];
    expect(codes.filter((code) => code === undefined)).toHaveLength(1);
    expect(codes.filter((code) => code === 1013)).toHaveLength(1);
    const [winner, loser] = one.closeCode === undefined ? [first, second] : [second, first];
    expect(subject.callsOf(loser)).not.toContain('start');
    await turns();
    expect(subject.callsOf(winner)).toContain('start');
    expect(subject.store.begun).toHaveLength(1);
    expect(subject.store.begun[0]?.environmentRef).toBe(REF_A);
  });
});

describe('a supported application checkpoint is restored in the pinned environment (AC6)', () => {
  test('a checkpoint written under ref A is restored, and the new session records ref A', async () => {
    // The host's own checkpoint store: serialized descriptors, keyed by name.
    const checkpoints = new Map<string, string>();
    let phase: 'produce' | 'restore' = 'produce';
    const launchFor = (request: AuthorizationRequest): LaunchSnapshot => {
      if (phase === 'produce') {
        return {
          ...LAUNCH,
          environmentRef: REF_A,
          cleanupSteps: [{ name: 'capture', run: () => ['artifact://workspace/state-1'] }],
        };
      }
      const stored = checkpoints.get('latest');
      if (stored === undefined) throw new Error('no checkpoint');
      const descriptor = parseCheckpointDescriptor(JSON.parse(stored));
      expect(request.sessionId).toBe(SESSION_TWO);
      return restoreLaunch(descriptor.environmentRef, descriptor);
    };
    const subject = restoreRig({
      launch: launchFor,
      verifyEnvironment: (reference) => reference === REF_A,
    });

    // Produce: a session under ref A ends, and the host writes a checkpoint from its record.
    const producer = subject.queue(scriptedProcess());
    await subject.client('user-1', SESSION_ONE).hello();
    await subject.finishSession(producer);
    const [produced] = await subject.list();
    const record = produced as SessionRecord;
    expect(record.started.environmentRef).toBe(REF_A);
    checkpoints.set(
      'latest',
      JSON.stringify({
        version: 1,
        environmentRef: record.started.environmentRef,
        key: record.key,
        artifacts: record.closed?.steps?.flatMap((step) => step.artifacts ?? []),
      }),
    );
    expect(JSON.parse(checkpoints.get('latest') ?? '{}')).toMatchObject({
      environmentRef: REF_A,
      artifacts: ['artifact://workspace/state-1'],
    });

    // Restore: the host reads and parses the checkpoint, and a new session starts under ref A.
    phase = 'restore';
    const restored = subject.queue(scriptedProcess());
    const connection = subject.client('user-1', SESSION_TWO);
    await connection.hello();
    expect(connection.closeCode).toBeUndefined();
    expect(subject.verified).toEqual([REF_A, REF_A]);
    await subject.finishSession(restored);
    const records = await subject.list();
    const next = records.find((candidate) => candidate.key.sessionId === SESSION_TWO);
    expect(next?.started.environmentRef).toBe(REF_A);
    expect(next?.closed?.environmentRef).toBe(REF_A);
    expect(subject.callsOf(restored)).toContain('start');
    // The identity is new, and what became of the prior session still comes from its own record.
    expect(next?.key.sessionId).not.toBe(record.key.sessionId);
    expect(await subject.server.readFate('user-1', SESSION_ONE)).toEqual({
      state: 'exited',
      exitCode: 0,
      signal: null,
    });
  });
});
