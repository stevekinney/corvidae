/**
 * COR-3683 — a start on a chat whose last run ended on a host that never saved it: the host was
 * killed after the run's workflow committed its end, or it is another host, still about to save.
 * The run's rows come from its transcript, so a message the run took is not run again, and a new
 * one runs after them. PostgreSQL runs wherever a server can be reached.
 *
 * Each scenario boots processes or opens several hosts, so it runs once at module scope, off Bun's
 * per-test clock (see `test/hoisted-scenario.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventType } from '@ag-ui/core';
import { principalFromUnauthenticatedLocal } from '@lostgradient/backchannel';
import { HANG_GUARD_MILLISECONDS, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { afterAll, describe, expect, it } from 'bun:test';

import { readAgUiStream, typesOf } from './http/ag-ui-stream.test-support.ts';
import {
  CHARGE,
  type EndedRunStore,
  FOLLOW_UP,
  openEndedRunHost,
  redacting,
} from './test/ended-run-host.ts';
import {
  expectScenarioPassed,
  type ScenarioOutcome,
  type ScenarioScope,
  settleScenario,
} from './test/hoisted-scenario.ts';

const CHILD = join(import.meta.dir, 'test', 'ended-run-crash-child.ts');
const NEW_MESSAGE = { id: 'user-2', role: 'user' as const, content: 'Something else' };
const ENDED_RUN = ['hello', 'First.', 'One more thing', 'Answer.'];

const directory = mkdtempSync(join(tmpdir(), 'corvidae-ended-run-'));
const database = await openPostgresTestDatabase();
afterAll(async () => {
  rmSync(directory, { recursive: true, force: true });
  await database?.[Symbol.asyncDispose]();
});

type Host = Awaited<ReturnType<typeof openEndedRunHost>>;

/**
 * What a host that holds none of the ended run answers: the repeat under another runId is refused,
 * the one under the run's own attaches, and neither asks the model; a new message is asked once,
 * after the run's rows.
 */
async function expectRowsRebuilt(host: Host): Promise<void> {
  // The model may answer from the start, so a repeat that is wrongly run ends, and fails here.
  host.answer();
  const refused = await readAgUiStream(await host.start('client-run-2', FOLLOW_UP));
  expect(refused.map(({ event }) => event)).toMatchObject([
    { type: EventType.RUN_ERROR, code: 'INVALID_INPUT' },
  ]);
  expect(await host.rows()).toEqual(ENDED_RUN);

  const attached = typesOf(await readAgUiStream(await host.start('client-run-1', FOLLOW_UP)));
  expect(attached.at(0)).toBe(EventType.RUN_STARTED);
  expect(attached.at(-1)).toBe(EventType.RUN_FINISHED);
  expect(host.requests).toEqual([]);

  const started = typesOf(await readAgUiStream(await host.start('client-run-3', NEW_MESSAGE)));
  expect(started.at(-1)).toBe(EventType.RUN_FINISHED);
  await host.bureau.internals.whenTaskRecorded(await host.lastRunId());
  expect(host.requests).toEqual([[...ENDED_RUN, 'Something else']]);
  expect(await host.rows()).toEqual([...ENDED_RUN, 'Something else', 'Second run.']);
}

async function killedHost(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const child = spawnWithHangGuard(['bun', CHILD, JSON.stringify(store)], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  scope.onHang(() => child.kill());
  await child.exited;
  expect(child.signalCode ?? (await new Response(child.stderr).text())).toBe('SIGKILL');

  const host = await openEndedRunHost(store, ['Second run.']);
  scope.onHang(() => host.close());
  try {
    // What the dead host left, also once this one has recovered what it can.
    await host.bureau.recovery();
    expect(await host.rows()).toEqual(['hello']);
    await expectRowsRebuilt(host);
  } finally {
    await host.close();
  }
}

async function secondHost(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const first = await openEndedRunHost(store, ['First.', 'Answer.']);
  const second = await openEndedRunHost(store, ['Second run.']);
  scope.onHang(() => Promise.all([first.close(), second.close()]));
  const save = await first.endWithSaveHeld();
  try {
    const ended = await first.lastRunId();
    await expectRowsRebuilt(second);
    // The first host's save lands last, and adds nothing.
    save.release();
    await first.bureau.internals.whenTaskRecorded(ended);
    expect(await second.rows()).toEqual([...ENDED_RUN, 'Something else', 'Second run.']);
  } finally {
    save.release();
    await second.close();
    await first.close();
  }
}

/**
 * The first host's run ends on an approval. Its save lands after the second host has read the chat
 * and before that host adds the run's rows: the approval stays, and nothing runs past it.
 */
async function approvalKept(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const first = await openEndedRunHost(store, [CHARGE]);
  const second = await openEndedRunHost(store, ['Second run.']);
  scope.onHang(() => Promise.all([first.close(), second.close()]));
  const save = await first.askWithSaveHeld();
  second.answer();
  const ended = await first.lastRunId();
  const read = second.holdTranscriptRead(ended);
  try {
    const started = second.start('client-run-2', NEW_MESSAGE);
    await read.reached;
    save.release();
    await first.bureau.internals.whenTaskRecorded(ended);
    const saved = await first.metadata();
    expect(Object.keys(saved['pendingApprovalOverrides'] as object)).toHaveLength(1);
    read.release();

    const refused = await readAgUiStream(await started);
    expect(refused.map(({ event }) => event)).toMatchObject([
      { type: EventType.RUN_ERROR, code: 'THREAD_BUSY' },
    ]);
    expect(second.requests).toEqual([]);
    expect(await second.metadata()).toEqual(saved);
  } finally {
    save.release();
    read.release();
    await second.close();
    await first.close();
  }
}

/**
 * COR-3680: the first host's run ends on an approval, and its save is held. A second host reads
 * the chat's rows for a start, and a third boots and writes the end. The approval waits through a
 * start on both, each row is there once, and the answer stays when the first host's save lands.
 */
async function answeredBeforeSave(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const first = await openEndedRunHost(store, [CHARGE]);
  const second = await openEndedRunHost(store, ['Second run.']);
  scope.onHang(() => Promise.all([first.close(), second.close()]));
  const save = await first.askWithSaveHeld();
  second.answer();
  const refusals = async (host: Host, runId: string) => {
    const events = await readAgUiStream(await host.start(runId, NEW_MESSAGE));
    return events.map(({ event }) => event);
  };
  const busy = [{ type: EventType.RUN_ERROR, code: 'THREAD_BUSY' }];
  let third: Host | undefined;
  try {
    const ended = await first.lastRunId();
    expect(await refusals(second, 'client-run-2')).toMatchObject(busy);
    const added = await second.rows();
    expect(added.slice(0, 2)).toEqual(['hello', 'Charging.']);

    third = await openEndedRunHost(store, ['Third run.']);
    third.answer();
    await third.bureau.recovery();
    expect(await third.rows()).toEqual(added);
    expect(await refusals(third, 'client-run-3')).toMatchObject(busy);
    const [review, ...others] = await third.bureau.reviews.listPending();
    expect(others).toEqual([]);
    await third.bureau.reviews.resolve({
      id: review!.id,
      decision: 'approve',
      principal: 'anonymous:local',
      reviewer: principalFromUnauthenticatedLocal(),
    });
    const answered = await third.history();
    expect(answered.map(({ toolResult }) => toolResult?.outcome)).toContain('success');
    expect(answered).toHaveLength(added.length);

    save.release();
    await first.bureau.internals.whenTaskRecorded(ended);
    expect(await third.history()).toEqual(answered);
    expect(await third.bureau.reviews.listPending()).toEqual([]);
  } finally {
    save.release();
    await third?.close();
    await second.close();
    await first.close();
  }
}

/**
 * COR-3680: a guardrail of the first host redacts the opening message, and the save of that run is
 * held while a newer run of the second host takes the chat. The redaction is in the held save.
 */
async function redactionKept(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const first = await openEndedRunHost(store, ['First.'], redacting('hello'));
  const second = await openEndedRunHost(store, ['Second run.']);
  scope.onHang(() => Promise.all([first.close(), second.close()]));
  const save = await first.askWithSaveHeld();
  second.answer();
  try {
    const ended = await first.lastRunId();
    const started = typesOf(await readAgUiStream(await second.start('client-run-2', NEW_MESSAGE)));
    expect(started.at(-1)).toBe(EventType.RUN_FINISHED);
    await second.bureau.internals.whenTaskRecorded(await second.lastRunId());

    save.release();
    await first.bureau.internals.whenTaskRecorded(ended);
    expect(await second.rows()).toEqual(['[redacted]', 'First.', 'Something else', 'Second run.']);
  } finally {
    save.release();
    await second.close();
    await first.close();
  }
}

/**
 * COR-3680: the first run's approval is answered while a second run, which began before that, waits
 * for its model. The second run then asks for an approval of its own, and its transcript has the
 * first question open. A host that boots before that run is saved leaves the answer.
 */
async function answerKeptAtBoot(scope: ScenarioScope, store: EndedRunStore): Promise<void> {
  const [toolCall] = CHARGE.toolCalls;
  const secondCharge = { ...CHARGE, toolCalls: [{ ...toolCall!, id: 'call-2' }] };
  const first = await openEndedRunHost(store, [CHARGE, secondCharge]);
  scope.onHang(() => first.close());
  first.answer();
  const outcomes = async (host: Host) => {
    const history = await host.history();
    return history.flatMap(({ toolResult }) => (toolResult ? [toolResult.outcome] : []));
  };
  const one = await first.startTask('One charge.');
  await first.bureau.internals.whenTaskRecorded(one.id);
  const { asked } = first.pauseModel();
  const save = first.holdSave();
  let booted: Host | undefined;
  try {
    const two = await first.startTask('And another.');
    await asked;
    const [review] = await first.bureau.reviews.listPending();
    expect(review!.id).toContain(one.id);
    await first.bureau.reviews.resolve({
      id: review!.id,
      decision: 'approve',
      principal: 'anonymous:local',
      reviewer: principalFromUnauthenticatedLocal(),
    });
    expect(await outcomes(first)).toEqual(['success']);
    first.answer();
    await save.reached;

    booted = await openEndedRunHost(store, []);
    await booted.bureau.recovery();
    expect(await outcomes(booted)).toEqual(['success', 'action_required']);
    const listed = await booted.bureau.reviews.listPending();
    expect(listed.map(({ id }) => id)).toEqual([expect.stringContaining(two.id)]);

    save.release();
    await first.bureau.internals.whenTaskRecorded(two.id);
    expect(await outcomes(booted)).toEqual(['success', 'action_required']);
  } finally {
    save.release();
    await booted?.close();
    await first.close();
  }
}

const SCENARIOS = {
  killed: killedHost,
  second: secondHost,
  approval: approvalKept,
  answered: answeredBeforeSave,
  redacted: redactionKept,
  earlier: answerKeptAtBoot,
};
const outcomes = new Map<string, ScenarioOutcome>();
for (const [name, run] of Object.entries(SCENARIOS)) {
  outcomes.set(
    `sqlite ${name}`,
    await settleScenario(
      (scope) => run(scope, { kind: 'sqlite', path: join(directory, `${name}.sqlite`) }),
      HANG_GUARD_MILLISECONDS,
    ),
  );
  if (database === null) continue;
  outcomes.set(
    `postgres ${name}`,
    await settleScenario(
      (scope) => run(scope, { kind: 'postgres', url: database.url, table: `ended_run_${name}` }),
      HANG_GUARD_MILLISECONDS,
    ),
  );
}

for (const [backend, name] of [
  ['sqlite', 'SQLite'],
  ['postgres', 'PostgreSQL'],
] as const) {
  describe.skipIf(backend === 'postgres' && database === null)(`over ${name}`, () => {
    it('takes the rows of a run whose host was killed before it saved them', () => {
      expectScenarioPassed(outcomes.get(`${backend} killed`));
    });

    it('takes the rows of a run another host has yet to save', () => {
      expectScenarioPassed(outcomes.get(`${backend} second`));
    });

    it('keeps the approval of a run another host saves before the rows are added', () => {
      expectScenarioPassed(outcomes.get(`${backend} approval`));
    });

    it('keeps the answer to an approval when the save of the run that asked lands after it', () => {
      expectScenarioPassed(outcomes.get(`${backend} answered`));
    });

    it('saves what a run redacted in its opening message after a newer run took the chat', () => {
      expectScenarioPassed(outcomes.get(`${backend} redacted`));
    });

    it('keeps the answer to an earlier run’s approval when a host boots before a later run is saved', () => {
      expectScenarioPassed(outcomes.get(`${backend} earlier`));
    });
  });
}
