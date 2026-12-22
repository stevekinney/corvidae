/**
 * COR-3421 — who last edited a schedule, one row for each write path.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { definitionEditorKey } from './definition-editor.ts';
import { SCHEDULE_FIELD_DECIDES, scheduleDigest, storedScheduleState } from './schedule-editor.ts';
import {
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
  person,
  UNKNOWN,
} from './testing/definition-editor-bureau.test-support.ts';

const worlds: EditorWorld[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

const by = (principal: string) => ({ actor: { principal } });

async function create(
  world: EditorWorld,
  principal?: string,
  definition: { readonly input?: string; readonly spec?: string } = {},
) {
  const summary = await world.bureau.schedules.create(
    { agentName: 'writer', input: 'x', spec: '1h', ...definition },
    principal === undefined ? {} : by(principal),
  );
  if (summary === undefined) throw new Error('no schedule was made');
  return summary.id;
}

const editorOf = (world: EditorWorld, id: string) => world.editorOf({ kind: 'schedule', id });

describe('each write path of a schedule', () => {
  it('names the caller who created it', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('names the run whose tool created it', async () => {
    const world = await start();
    const summary = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'x', spec: '1h' },
      { createdByRun: 'run-1', ...by(ALICE) },
    );
    expect(await editorOf(world, summary!.id)).toEqual({ by: 'agent-run', runId: 'run-1' });
  });

  it.each([
    ['no actor', undefined],
    ['the uncredentialed local caller', 'anonymous:local'],
    ['a service of Bureau’s', 'system:scheduler'],
  ])('reads unknown when made by %s', async (_name, principal) => {
    const world = await start();
    const id = await create(world, principal);
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
  });

  it('does not take the owner named in the definition for the editor', async () => {
    const world = await start();
    const summary = await world.bureau.schedules.create({
      agentName: 'writer',
      input: JSON.stringify({ editor: person(BOB), principal: BOB }),
      spec: '1h',
      principal: BOB,
    });
    expect(await editorOf(world, summary!.id)).toEqual(UNKNOWN);
  });

  it('names whoever last changed what it runs or when', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await world.bureau.schedules.update(id, { spec: '2h' }, by(BOB));
    expect(await editorOf(world, id)).toEqual(person(BOB));
    await world.bureau.schedules.update(id, { spec: '2h', input: 'y' }, by(ALICE));
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('keeps the editor through an update that changes neither', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await world.bureau.schedules.update(id, { spec: '1h', description: 'Renamed' }, by(BOB));
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('reads unknown after an update nobody in particular made', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await world.bureau.schedules.update(id, { spec: '2h' });
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
  });

  it('keeps the editor through pause, resume, skip, unskip and run now', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await world.bureau.schedules.pause(id, by(BOB));
    await world.bureau.schedules.resume(id, by(BOB));
    const next = (await world.bureau.schedules.get(id))!.nextFireAt!;
    await world.bureau.schedules.skipNext(id, by(BOB), next);
    await world.bureau.schedules.unskip(id, next, by(BOB));
    await world.bureau.schedules.runNow(id);
    await world.bureau.schedules.cancel(id);
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('keeps the editor through a direct Weft pause and resume', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    const engine = world.bureau.durableEngine()!;
    await engine.pauseSchedule(id);
    await engine.resumeSchedule(id);
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('reads unknown after a direct Weft update', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await world.bureau.durableEngine()!.updateSchedule(id, '0 * * * *');
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
  });

  it('keeps the editor when only the schedule’s authority is held', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    const engine = world.bureau.durableEngine()!;
    const state = await storedScheduleState(engine, id);
    await engine.replaceScheduleInput(
      id,
      { ...(state!.input as object), authorityHold: 'revoked' },
      { expectedRevision: state!.revision as number },
    );
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });

  it('reads unknown after a direct input replacement that changes what runs', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    const engine = world.bureau.durableEngine()!;
    const state = await storedScheduleState(engine, id);
    await engine.replaceScheduleInput(
      id,
      { ...(state!.input as object), input: 'something else' },
      { expectedRevision: state!.revision as number },
    );
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
  });

  it('answers unknown for a schedule that is not there', async () => {
    const world = await start();
    expect(await editorOf(world, 'none')).toEqual(UNKNOWN);
  });

  it('answers for the input a fire received, and only while it is still the schedule’s', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    const fired = (await storedScheduleState(world.bureau.durableEngine()!, id))!.input;
    const answer = () => world.editorOf({ kind: 'schedule', id, firedInput: fired });
    expect(await answer()).toEqual(person(ALICE));
    await world.bureau.schedules.update(id, { spec: '1h', input: 'y' }, by(BOB));
    expect(await answer()).toEqual(UNKNOWN);
  });
});

describe('a stop between the schedule’s write and its editor’s', () => {
  it('leaves a new schedule with no editor', async () => {
    const world = await start();
    world.stopRecording();
    const id = await create(world, ALICE);
    expect(await world.bureau.schedules.get(id)).not.toBeNull();
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
  });

  it('leaves an updated schedule with no editor, not the one before', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    world.stopRecording();
    await world.bureau.schedules.update(id, { spec: '2h' }, by(BOB));
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
    expect(await world.storage.get(definitionEditorKey('schedule', id))).toBeNull();
  });

  it('keeps the editor of a schedule whose update was refused', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await expect(
      world.bureau.schedules.update(id, { spec: '2h' }, { expectedRevision: 99, ...by(BOB) }),
    ).rejects.toThrow();
    expect(await editorOf(world, id)).toEqual(person(ALICE));
  });
});

describe('two edits at once', () => {
  it('leaves the editor of the one that committed last', async () => {
    const world = await start();
    const id = await create(world, ALICE);
    await Promise.all([
      world.bureau.schedules.update(id, { spec: '2h' }, by(ALICE)),
      world.bureau.schedules.update(id, { spec: '3h' }, by(BOB)),
    ]);
    const summary = await world.bureau.schedules.get(id);
    const winner = summary!.intervalMs === 7_200_000 ? ALICE : BOB;
    expect(await editorOf(world, id)).toEqual(person(winner));
  });
});

describe('the digest of a schedule', () => {
  const state = {
    workflowType: 'agentRun',
    input: { agentName: 'writer', input: 'x' },
    cronExpression: '0 * * * *',
    intervalMs: 60_000,
    timeZone: 'UTC',
    overlap: 'skip',
    backfill: false,
    jitterMs: 0,
    revisionPolicy: 'latest',
    pinnedRevision: 'r1',
    createdAt: 1,
  };
  const fields = Object.entries(SCHEDULE_FIELD_DECIDES);

  it.each(fields.filter(([, decides]) => decides).map(([field]) => field))(
    'changes with %s',
    (field) => {
      expect(scheduleDigest({ ...state, [field]: 'other' })).not.toBe(scheduleDigest(state));
    },
  );

  it.each(fields.filter(([, decides]) => !decides).map(([field]) => field))(
    'does not change with %s',
    (field) => {
      expect(scheduleDigest({ ...state, [field]: 'other' })).toBe(scheduleDigest(state));
    },
  );

  it('counts a field Weft does not have yet', () => {
    expect(scheduleDigest({ ...state, added: true })).not.toBe(scheduleDigest(state));
  });

  it('ignores an agent schedule’s authority, and no other schedule’s', () => {
    const held = { ...state.input, authorityHold: 'revoked', workspaceAuthority: {} };
    expect(scheduleDigest({ ...state, input: held })).toBe(scheduleDigest(state));
    const code = { ...state, workflowType: 'plugin:job' };
    expect(scheduleDigest({ ...code, input: held })).not.toBe(scheduleDigest(code));
  });
});
