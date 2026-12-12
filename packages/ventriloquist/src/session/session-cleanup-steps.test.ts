import { describe, expect, test } from 'bun:test';

import type { CleanupOutcome } from '../protocol/messages.ts';
import {
  MAXIMUM_ARTIFACT_REFERENCES,
  MAXIMUM_ARTIFACT_REFERENCE_BYTES,
  MAXIMUM_CLEANUP_STEPS,
  MAXIMUM_STEP_NAME_LENGTH,
  parseArtifactReferences,
  parseCleanupSteps,
  type CleanupStep,
} from './cleanup-steps.ts';
import { createDeferred } from './fixtures/deferred.ts';
import { ManualClock } from './fixtures/manual-clock.ts';
import { ResourceDeclarationError } from './resource-declaration.ts';
import { closed as closedPhase } from './session-record.test-support.ts';
import { SessionRecordError, parseSessionClosed } from './session-record.ts';
import { SessionSlot } from './session-slot.ts';
import { DEFAULT_SESSION_BUDGETS } from './session-types.ts';
import { SESSION_ID, createHarness, flush, startAndAttach } from './session.test-support.ts';
import { Session } from './session.ts';

const CANARY = 'sk-canary-step-3e8b';
const DEADLINE = DEFAULT_SESSION_BUDGETS.cleanupDeadlineMilliseconds;

const MOUNTS = [
  {
    id: 'workspace',
    source: { kind: 'directory', path: '/srv/workspace' },
    target: '/workspace',
    access: 'read-write',
    lifetime: 'session',
  },
] as const;

function step(name: string, run: CleanupStep['run'] = () => undefined): CleanupStep {
  return { name, run };
}

function refusedReferences(value: unknown): ResourceDeclarationError {
  try {
    parseArtifactReferences(value);
  } catch (error) {
    if (error instanceof ResourceDeclarationError) return error;
    throw error;
  }
  throw new Error('the references were accepted');
}

function refusedSteps(value: unknown): ResourceDeclarationError {
  try {
    parseCleanupSteps(value);
  } catch (error) {
    if (error instanceof ResourceDeclarationError) return error;
    throw error;
  }
  throw new Error('the steps were accepted');
}

describe('each step is bounded by the cleanup deadline', () => {
  test('steps run once the sources and the backend are released, in no order among themselves', async () => {
    const log: string[] = [];
    const harness = createHarness({
      backend: {
        cleanup: () => {
          log.push('backend');
          return Promise.resolve('complete');
        },
      },
      declared: {
        cleanupSteps: [
          step('first', () => void log.push('first')),
          step('second', () => void log.push('second')),
        ],
      },
    });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(log).toEqual(['backend', 'first', 'second']);
    expect(summary.steps).toEqual([
      { name: 'first', outcome: 'complete' },
      { name: 'second', outcome: 'complete' },
    ]);
    expect(summary.cleanup).toBe('complete');
  });

  test('a rejection is incomplete, and so is a synchronous throw', async () => {
    const harness = createHarness({
      declared: {
        cleanupSteps: [
          step('rejects', () => Promise.reject(new Error(CANARY))),
          step('throws', () => {
            throw new Error(CANARY);
          }),
          step('rejects-with-text', () => Promise.reject(CANARY)),
          step('fine'),
        ],
      },
    });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(summary.steps).toEqual([
      { name: 'rejects', outcome: 'incomplete' },
      { name: 'throws', outcome: 'incomplete' },
      { name: 'rejects-with-text', outcome: 'incomplete' },
      { name: 'fine', outcome: 'complete' },
    ]);
    expect(summary).toMatchObject({ cleanup: 'incomplete', quarantined: true });
    expect(JSON.stringify(summary)).not.toContain(CANARY);
    expect(harness.session.snapshot.quarantined).toBe(true);
  });

  test('a step still unsettled at the deadline is unknown, and does not hold back the others', async () => {
    const hung = createDeferred<void>();
    const harness = createHarness({
      declared: {
        cleanupSteps: [step('hangs', () => hung.promise), step('quick', () => Promise.resolve())],
      },
    });
    await startAndAttach(harness);
    const closing = harness.session.stop();
    await flush();
    expect(harness.session.snapshot.closed).toBe(false);
    harness.clock.advance(DEADLINE - 1);
    await flush();
    expect(harness.session.snapshot.closed).toBe(false);
    harness.clock.advance(1);
    const summary = await closing;
    expect(summary.steps).toEqual([
      { name: 'hangs', outcome: 'unknown' },
      { name: 'quick', outcome: 'complete' },
    ]);
    expect(summary).toMatchObject({ cleanup: 'unknown', quarantined: true });
    expect(harness.clock.pendingTimers).toBe(0);
  });

  test('a step that settles after the deadline changes nothing', async () => {
    const late = createDeferred<readonly string[]>();
    const harness = createHarness({
      declared: { cleanupSteps: [step('late', () => late.promise)] },
    });
    await startAndAttach(harness);
    const closing = harness.session.stop();
    await flush();
    harness.clock.advance(DEADLINE);
    const summary = await closing;
    late.resolve(['artifact://too-late']);
    await flush();
    expect(summary.steps).toEqual([{ name: 'late', outcome: 'unknown' }]);
    expect(await harness.session.closed).toBe(summary);
  });

  test('a step that rejects after the deadline is handled, not an unhandled rejection', async () => {
    const late = createDeferred<void>();
    const harness = createHarness({
      declared: { cleanupSteps: [step('late', () => late.promise)] },
    });
    await startAndAttach(harness);
    const closing = harness.session.stop();
    await flush();
    harness.clock.advance(DEADLINE);
    await closing;
    late.reject(new Error(CANARY));
    await flush();
    expect(harness.session.snapshot.closed).toBe(true);
  });

  test('a step is called with no receiver and runs once', async () => {
    let receiver: unknown = 'unset';
    let calls = 0;
    const harness = createHarness({
      declared: {
        cleanupSteps: [
          step('observes', function (this: unknown) {
            receiver = typeof this;
            calls += 1;
          }),
        ],
      },
    });
    await startAndAttach(harness);
    await harness.session.stop();
    await harness.session.stop();
    expect(receiver).toBe('undefined');
    expect(calls).toBe(1);
  });

  test('steps run when the session never started, so what the host attached is still released', async () => {
    let ran = false;
    const harness = createHarness({
      declared: { cleanupSteps: [step('release', () => void (ran = true))] },
    });
    const summary = await harness.session.stop();
    expect(ran).toBe(true);
    expect(summary.steps).toEqual([{ name: 'release', outcome: 'complete' }]);
  });
});

describe('the cleanup outcome is the worst of the steps and the backend', () => {
  const outcomes: readonly CleanupOutcome[] = ['complete', 'incomplete', 'unknown'];
  const rank: Record<CleanupOutcome, number> = { complete: 0, incomplete: 1, unknown: 2 };

  async function runStep(outcome: CleanupOutcome): Promise<CleanupStep['run']> {
    if (outcome === 'complete') return () => undefined;
    if (outcome === 'incomplete') return () => Promise.reject(new Error('failed'));
    return () => new Promise<void>(() => undefined);
  }

  const matrix = outcomes.flatMap((backend) =>
    outcomes.map((stepOutcome) => [backend, stepOutcome] as const),
  );

  test.each(matrix)('backend %s with a step that is %s', async (backend, stepOutcome) => {
    const harness = createHarness({
      backend: { cleanup: () => Promise.resolve(backend) },
      declared: { cleanupSteps: [step('only', await runStep(stepOutcome))] },
    });
    await startAndAttach(harness);
    const closing = harness.session.stop();
    await flush();
    if (stepOutcome === 'unknown') harness.clock.advance(DEADLINE);
    const summary = await closing;
    const worst = rank[backend] >= rank[stepOutcome] ? backend : stepOutcome;
    expect(summary.cleanup).toBe(worst);
    expect(summary.quarantined).toBe(worst !== 'complete');
    expect(summary.steps).toEqual([{ name: 'only', outcome: stepOutcome }]);
  });

  test('a backend that fails to clean up quarantines even when every step completed', async () => {
    const harness = createHarness({
      backend: { cleanup: () => Promise.resolve('incomplete') },
      declared: { cleanupSteps: [step('capture')] },
    });
    await startAndAttach(harness);
    expect(await harness.session.stop()).toMatchObject({
      cleanup: 'incomplete',
      steps: [{ name: 'capture', outcome: 'complete' }],
    });
  });

  test('a session that declared no steps carries no steps in its summary', async () => {
    const harness = createHarness();
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(Object.hasOwn(summary, 'steps')).toBe(false);
    const empty = createHarness({ declared: { cleanupSteps: [] } });
    expect(Object.hasOwn(await empty.session.stop(), 'steps')).toBe(false);
  });
});

describe('artifact references a step returns', () => {
  test('are recorded as given, in the order the step returned them', async () => {
    const references = [
      's3://bucket/run-1/log.txt',
      'workspace:/out/report.html',
      'ref/with spaces',
    ];
    const harness = createHarness({
      declared: {
        cleanupSteps: [step('capture', () => Promise.resolve(references)), step('plain')],
      },
    });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(summary.steps).toEqual([
      { name: 'capture', outcome: 'complete', artifacts: references },
      { name: 'plain', outcome: 'complete' },
    ]);
    expect(Object.isFrozen(summary.steps?.[0]?.artifacts)).toBe(true);
  });

  test('the step list is a copy: changing what the step returned afterwards changes nothing', async () => {
    const references = ['a', 'b'];
    const harness = createHarness({
      declared: { cleanupSteps: [step('capture', () => references)] },
    });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    references.push('c');
    references[0] = 'changed';
    expect(summary.steps?.[0]?.artifacts).toEqual(['a', 'b']);
  });

  test.each([
    ['a number', [7]],
    ['null', [null]],
    ['an object', [{ uri: 'x' }]],
    ['an empty string', ['']],
    ['a NUL', ['workspace\u0000/out']],
    ['a newline', ['workspace\n/out']],
    ['a duplicate', ['a', 'b', 'a']],
    ['a string instead of a list', 'a'],
    ['an object instead of a list', { 0: 'a', length: 1 }],
    ['null instead of a list', null],
    [
      'too many references',
      Array.from({ length: MAXIMUM_ARTIFACT_REFERENCES + 1 }, (_, n) => `r${n}`),
    ],
    ['an oversize reference', ['x'.repeat(MAXIMUM_ARTIFACT_REFERENCE_BYTES + 1)]],
  ] as const)(
    'a bad list (%s) is a failed step, and nothing it returned is recorded',
    async (_name, returned) => {
      const harness = createHarness({
        declared: {
          cleanupSteps: [step('capture', () => returned as never), step('plain')],
        },
      });
      await startAndAttach(harness);
      const summary = await harness.session.stop();
      expect(summary.steps).toEqual([
        { name: 'capture', outcome: 'incomplete' },
        { name: 'plain', outcome: 'complete' },
      ]);
      expect(summary).toMatchObject({ cleanup: 'incomplete', quarantined: true });
    },
  );
});

describe('the artifact reference bounds', () => {
  test('pins 64 references and 1,024 UTF-8 bytes', () => {
    expect(MAXIMUM_ARTIFACT_REFERENCES).toBe(64);
    expect(MAXIMUM_ARTIFACT_REFERENCE_BYTES).toBe(1_024);
  });

  test('64 references pass and 65 are refused', () => {
    const list = (count: number): string[] => Array.from({ length: count }, (_, n) => `r${n}`);
    expect(parseArtifactReferences(list(64))).toHaveLength(64);
    expect(refusedReferences(list(65)).field).toBe('artifacts');
    expect(parseArtifactReferences([])).toEqual([]);
  });

  test('a 1,024-byte reference passes and a 1,025-byte one is refused', () => {
    expect(parseArtifactReferences(['x'.repeat(1_024)])).toHaveLength(1);
    expect(refusedReferences(['x'.repeat(1_025)]).field).toBe('artifacts[0]');
  });

  test('the bound is UTF-8 bytes, not characters', () => {
    // Two bytes each: 512 of them are 1,024 bytes in 512 characters.
    expect(parseArtifactReferences(['é'.repeat(512)])).toHaveLength(1);
    expect(refusedReferences(['é'.repeat(513)]).field).toBe('artifacts[0]');
    // Four bytes each: 256 of them are 1,024 bytes in 512 UTF-16 units.
    expect(parseArtifactReferences(['😀'.repeat(256)])).toHaveLength(1);
    expect(refusedReferences(['😀'.repeat(257)]).field).toBe('artifacts[0]');
  });

  test('a lone surrogate and a control character are refused, and the error never holds the value', () => {
    expect(refusedReferences([`a\ud800b${CANARY}`]).message).not.toContain(CANARY);
    expect(refusedReferences([`${CANARY}\u0000`]).message).not.toContain(CANARY);
    expect(refusedReferences([`${CANARY}\u001b[31m`]).code).toBe('invalid-artifact-references');
  });

  test('a repeated reference is named by position, and distinct near-duplicates pass', () => {
    expect(refusedReferences(['a', 'b', 'a']).field).toBe('artifacts[2]');
    expect(parseArtifactReferences(['a', 'A', 'a '])).toHaveLength(3);
  });

  test('a list the caller changes afterwards is not the list that was validated', () => {
    const list = ['a', 'b'];
    const parsed = parseArtifactReferences(list);
    list.push('c');
    expect(parsed).toEqual(['a', 'b']);
    expect(Object.isFrozen(parsed)).toBe(true);
  });
});

describe('cleanup step declarations', () => {
  const cases: readonly (readonly [string, unknown, string])[] = [
    ['a duplicate name', [step('a'), step('a')], 'cleanupSteps[1].name'],
    ['an empty name', [step('')], 'cleanupSteps[0].name'],
    ['a non-string name', [{ name: 7, run: () => undefined }], 'cleanupSteps[0].name'],
    ['an over-long name', [step('n'.repeat(MAXIMUM_STEP_NAME_LENGTH + 1))], 'cleanupSteps[0].name'],
    ['a control character in a name', [step('a\u0000b')], 'cleanupSteps[0].name'],
    ['a run that is not a function', [{ name: 'a', run: 'rm -rf /' }], 'cleanupSteps[0].run'],
    ['a missing run', [{ name: 'a' }], 'cleanupSteps[0].run'],
    ['a field the schema does not name', [{ ...step('a'), secret: CANARY }], 'cleanupSteps[0]'],
    ['an entry that is not an object', ['a'], 'cleanupSteps[0]'],
    ['a non-array', { 0: step('a'), length: 1 }, 'cleanupSteps'],
    [
      'too many steps',
      Array.from({ length: MAXIMUM_CLEANUP_STEPS + 1 }, (_, n) => step(`s${n}`)),
      'cleanupSteps',
    ],
  ];

  test.each(cases)('%s is refused', (_name, value, field) => {
    const error = refusedSteps(value);
    expect(error.code).toBe('invalid-cleanup-steps');
    expect(error.field).toBe(field);
    expect(error.message).not.toContain(CANARY);
  });

  test('the maximum number of steps with the longest names is accepted', () => {
    const steps = Array.from({ length: MAXIMUM_CLEANUP_STEPS }, (_, n) =>
      step(`${String(n).padStart(2, '0')}${'n'.repeat(MAXIMUM_STEP_NAME_LENGTH - 2)}`),
    );
    expect(parseCleanupSteps(steps)).toHaveLength(MAXIMUM_CLEANUP_STEPS);
  });

  test('a session with a malformed step is never built', () => {
    expect(
      () =>
        new Session({
          sessionId: SESSION_ID,
          profile: { profileId: 'shell' },
          dimensions: { columns: 80, rows: 24 },
          clock: new ManualClock(),
          sources: [],
          cleanupSteps: [step('a'), step('a')],
        }),
    ).toThrow(ResourceDeclarationError);
  });

  test('replacing a step after the session was built runs the validated one', async () => {
    const steps = [step('a', () => ['kept'])];
    const harness = createHarness({ declared: { cleanupSteps: steps } });
    steps[0] = step('a', () => ['replaced']);
    steps.push(step('b'));
    const summary = await harness.session.stop();
    expect(summary.steps).toEqual([{ name: 'a', outcome: 'complete', artifacts: ['kept'] }]);
  });
});

describe('session mounts are released inside the backend cleanup', () => {
  test('a release that completes leaves the slot free for a replacement', async () => {
    let released = 0;
    const harness = createHarness({
      backend: {
        supportsMounts: true,
        cleanup: () => {
          released += 1;
          return Promise.resolve('complete');
        },
      },
      declared: { mounts: MOUNTS },
    });
    await startAndAttach(harness);
    const summary = await harness.session.stop();
    expect(released).toBe(1);
    expect(summary).toMatchObject({ cleanup: 'complete', quarantined: false });
  });

  test('a release that fails is incomplete, and quarantines the slot', async () => {
    const slot = new SessionSlot();
    const clock = new ManualClock();
    const admission = slot.create({
      sessionId: SESSION_ID,
      profile: { profileId: 'shell' },
      dimensions: { columns: 80, rows: 24 },
      clock,
      sources: [],
      backend: {
        mode: 'pty',
        supportsMounts: true,
        start: () => Promise.resolve(),
        write: () => Promise.resolve(),
        cleanup: () => Promise.reject(new Error('the mount is busy')),
      },
      mounts: MOUNTS,
    });
    if (!admission.accepted) throw new Error('the slot refused the session');
    await admission.session.start();
    const summary = await admission.session.stop();
    expect(summary).toMatchObject({ cleanup: 'incomplete', quarantined: true });
    expect(
      slot.create({
        sessionId: '6d9d9a52-3a1e-4f67-8f7b-0c0f2f0c5e11',
        profile: { profileId: 'shell' },
        dimensions: { columns: 80, rows: 24 },
        clock,
        sources: [],
      }),
    ).toEqual({ accepted: false, reason: 'quarantined' });
  });

  test('a release that never answers is unknown at the deadline, and quarantines as well', async () => {
    const harness = createHarness({
      backend: { supportsMounts: true, cleanup: () => new Promise(() => undefined) },
      declared: { mounts: MOUNTS },
    });
    await startAndAttach(harness);
    const closing = harness.session.stop();
    await flush();
    harness.clock.advance(DEADLINE);
    expect(await closing).toMatchObject({ cleanup: 'unknown', quarantined: true });
    expect(harness.session.snapshot.quarantined).toBe(true);
  });
});

describe('the record keeps what the summary says', () => {
  const stepRecord = (steps: unknown, usage?: unknown) => ({
    ...closedPhase(),
    ...(steps === undefined ? {} : { steps }),
    ...(usage === undefined ? {} : { usage }),
  });

  test('a closed phase with steps, artifacts and usage reads back as written', () => {
    const closed = parseSessionClosed(
      stepRecord(
        [
          { name: 'capture', outcome: 'complete', artifacts: ['a', 'b'] },
          { name: 'upload', outcome: 'unknown' },
        ],
        {
          wallClockMilliseconds: 1_200,
          outputBytes: 4_096,
          cpuMilliseconds: 0,
          peakMemoryBytes: 8,
        },
      ),
    );
    expect(closed.steps).toEqual([
      { name: 'capture', outcome: 'complete', artifacts: ['a', 'b'] },
      { name: 'upload', outcome: 'unknown' },
    ]);
    expect(closed.usage).toEqual({
      wallClockMilliseconds: 1_200,
      outputBytes: 4_096,
      cpuMilliseconds: 0,
      peakMemoryBytes: 8,
    });
  });

  test('a closed phase written before steps and usage existed still reads', () => {
    const closed = parseSessionClosed(closedPhase());
    expect(Object.hasOwn(closed, 'steps')).toBe(false);
    expect(Object.hasOwn(closed, 'usage')).toBe(false);
  });

  test.each([
    [
      'a repeated step name',
      [
        { name: 'a', outcome: 'complete' },
        { name: 'a', outcome: 'complete' },
      ],
    ],
    ['an empty list of steps', []],
    ['a step with an unknown outcome', [{ name: 'a', outcome: 'done' }]],
    [
      'a step with a field the schema does not name',
      [{ name: 'a', outcome: 'complete', error: CANARY }],
    ],
    ['a step with an empty artifact list', [{ name: 'a', outcome: 'complete', artifacts: [] }]],
    [
      'a step with a repeated artifact',
      [{ name: 'a', outcome: 'complete', artifacts: ['x', 'x'] }],
    ],
    [
      'a step with a NUL in an artifact',
      [{ name: 'a', outcome: 'complete', artifacts: ['x\u0000'] }],
    ],
    [
      'a step with an oversize artifact',
      [{ name: 'a', outcome: 'complete', artifacts: ['é'.repeat(513)] }],
    ],
    [
      'a step with too many artifacts',
      [
        {
          name: 'a',
          outcome: 'complete',
          artifacts: Array.from({ length: 65 }, (_, n) => `r${n}`),
        },
      ],
    ],
    [
      'too many steps',
      Array.from({ length: MAXIMUM_CLEANUP_STEPS + 1 }, (_, n) => ({
        name: `s${n}`,
        outcome: 'complete',
      })),
    ],
  ])('refuses %s', (_name, steps) => {
    expect(() => parseSessionClosed(stepRecord(steps))).toThrow(SessionRecordError);
  });

  test.each([
    ['a negative figure', { wallClockMilliseconds: -1, outputBytes: 0 }],
    ['a fractional figure', { wallClockMilliseconds: 1.5, outputBytes: 0 }],
    ['a missing core figure', { wallClockMilliseconds: 1 }],
    ['a figure the schema does not name', { wallClockMilliseconds: 1, outputBytes: 0, disk: 1 }],
    ['a string figure', { wallClockMilliseconds: '1', outputBytes: 0 }],
  ])('refuses usage with %s', (_name, usage) => {
    expect(() => parseSessionClosed(stepRecord(undefined, usage))).toThrow(SessionRecordError);
  });
});
