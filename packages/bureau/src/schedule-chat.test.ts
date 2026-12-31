/**
 * COR-3729 — a schedule whose fires can't go on in the chat they continue is held and says why, and
 * goes on in a new chat only when its owner asks. One whose chat is fine runs as it always does.
 */
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createAgent } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { decode, KEYS, ScheduleStaleRevisionError, workflow } from '@lostgradient/weft';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { z } from 'zod';

import { ContextDeletedError } from './bureau-errors.ts';
import { openBureau, OWNER, rpc } from './http/management/management-fixtures.test-support.ts';
import { serveWorkflows } from './http/management/workflows-fixtures.test-support.ts';
import type {
  WorkspaceMembership,
  WorkspaceMembershipOptions,
} from './http/workspace-principal.ts';
import type { ScheduleChatCause } from './schedule-chat.ts';
import { ScheduleChatUnavailableError, writesChatHold } from './schedule-chat.ts';
import { cleanUp, cleanups, HOUR } from './testing/expired-reviews.test-support.ts';

const CHAT = 'chat';

/** The storage key of the chat's body: Operative's prefix, then each character in hex. */
const CHAT_BODY_KEY = `agent-session-v2:body:${Array.from(CHAT, (character) =>
  character.charCodeAt(0).toString(16).padStart(4, '0'),
).join('')}`;

/** Two hours out, so an hourly schedule created or resumed by then has one fire due. */
const LATER = 2 * HOUR;

/** `kit:echo`, a workflow a schedule can start. */
const kit = {
  descriptor: definePlugin({
    name: 'kit',
    version: '1.0.0',
    description: 'Contributes a workflow.',
    setup: () => ({
      workflows: [
        {
          ...workflow({ name: 'echo' }).execute(async function* (_context, input: unknown) {
            yield* [];
            return input;
          }),
          title: 'Echo',
          inputSchema: z.unknown(),
        },
      ],
    }),
  }),
  source: 'package' as const,
  location: '@example/kit',
};

const member = (subject: string): WorkspaceMembership => ({
  version: 1,
  workspaceId: 'workspace-a',
  actorId: subject,
  actorKind: 'user',
  owner: `api-key:${subject}`,
  membershipRevision: 'revision-1',
  capabilities: ['workspace:use', 'workspace:manage'],
});

/** A workspace in which every API key is a member of its own. */
const WORKSPACE: WorkspaceMembershipOptions = {
  workspaceId: 'workspace-a',
  resolveMembership: async ({ subject }) => member(subject ?? 'unknown'),
  resolveOwnerMembership: async (owner) => member(owner.replace('api-key:', '')),
};

async function openHost(options: { workspace?: WorkspaceMembershipOptions } = {}) {
  let calls = 0;
  const answers = (name: string) =>
    createAgent({
      name,
      description: name,
      generate: async () => {
        calls += 1;
        return { content: 'done', toolCalls: [] };
      },
    });
  const served = await openBureau({
    agents: { asker: answers('asker'), other: answers('other') },
    bureauOptions: {
      maintenance: 'manual',
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
    },
  });
  cleanups.push(() => served.dispose());
  const { bureau } = served;
  const { schedules, contexts } = bureau;

  /** Resolves once nothing runs in `contextId`. */
  const idle = (contextId: string) =>
    waitUntil(async () => {
      const activity = await bureau.internals.taskRegistry.activityOf([contextId]);
      return activity.get(contextId) === 'idle';
    });

  return {
    ...served,
    calls: () => calls,
    idle,
    /** A chat of `principal` with `agent`, with one turn that has ended. */
    async chat(principal: string = OWNER.alice, agent = 'asker') {
      const run = await bureau.tasks.start(agent, 'hello', { contextId: CHAT, principal });
      await run.result();
      await idle(CHAT);
    },
    /** Alice's hourly schedule of the agent `asker`, in the chat unless told otherwise. */
    async schedule(where: { sessionId: string } | { continueChat: true } = { sessionId: CHAT }) {
      const made = await schedules.create({
        agentName: 'asker',
        input: 'go',
        spec: '1h',
        principal: OWNER.alice,
        ...where,
      });
      return made!.id;
    },
    async status(id: string) {
      const schedule = await schedules.get(id);
      return schedule?.status;
    },
    /** Resolves once Bureau holds the schedule for its chat, and answers why. */
    async held(id: string): Promise<ScheduleChatCause> {
      let cause: ScheduleChatCause | undefined;
      await waitUntil(async () => {
        const blocker = await schedules.blocker(id);
        if (blocker === undefined || blocker.kind === 'workflow-cannot-load') return false;
        cause = blocker.kind;
        const schedule = await schedules.get(id);
        return blocker.status === 'active' && schedule?.status === 'paused';
      });
      return cause!;
    },
    /** The IDs of every chat there is. */
    async chats() {
      const listed = await contexts.list({ limit: 100 });
      return listed.map((item) => item.id).toSorted();
    },
    engine: bureau.durableEngine()!,
    /** Holds schedule `id` as Bureau does, whatever its chat. */
    async hold(id: string) {
      const { revision } = (await schedules.get(id))!;
      await bureau.durableEngine()!.pauseSchedule(id, {
        expectedRevision: revision,
        additionalOperations: [writesChatHold(id, revision + 1)],
      });
    },
    /** Whether the store holds the record that Bureau paused schedule `id` for its chat. */
    async isMarked(id: string): Promise<boolean> {
      const key = `schedule-chat-hold:v1:${encodeURIComponent(id)}`;
      return (await bureau.durableEngine()!.storage.get(key)) !== null;
    },
    /** The input the engine holds for schedule `id`, as stored. */
    async storedInput(id: string): Promise<unknown> {
      const bytes = await bureau.durableEngine()!.storage.get(KEYS.schedule(id));
      return Reflect.get(decode(bytes!) as object, 'input');
    },
    /** Resolves once there are `count` chats. */
    chatCount: (count: number) =>
      waitUntil(async () => {
        const listed = await contexts.list({ limit: 100 });
        return listed.length === count;
      }),
    viewOf: (id: string, key = 'alice-key') =>
      rpc(served.handler, 'bureau.schedules.get', { scheduleId: id }, key),
  };
}

type Host = Awaited<ReturnType<typeof openHost>>;

/** How each cause comes about, for a schedule that continues the chat. */
const CAUSES: ReadonlyArray<{
  readonly cause: ScheduleChatCause;
  readonly arrange: (host: Host) => Promise<string>;
}> = [
  {
    cause: 'chat-deleted',
    async arrange(host) {
      await host.chat();
      const id = await host.schedule();
      await host.bureau.contexts.delete(CHAT);
      return id;
    },
  },
  {
    cause: 'chat-archived',
    async arrange(host) {
      await host.chat();
      const id = await host.schedule();
      await host.bureau.contexts.archive(CHAT);
      return id;
    },
  },
  {
    // The chat is made after the schedule, by a run of another agent.
    cause: 'chat-of-another-agent',
    async arrange(host) {
      const id = await host.schedule();
      await host.chat(OWNER.alice, 'other');
      await host.bureau.maintain(Date.now() + LATER);
      return id;
    },
  },
  {
    // And here by another person, whose chat is not Alice's to hear of.
    cause: 'chat-not-found',
    async arrange(host) {
      const id = await host.schedule();
      await host.chat(OWNER.bob);
      await host.bureau.maintain(Date.now() + LATER);
      return id;
    },
  },
];

afterEach(cleanUp);

describe.each(CAUSES)('a schedule whose chat is refused as $cause', ({ cause, arrange }) => {
  it('is held, says why, starts nothing and makes no chat', async () => {
    const host = await openHost();
    const id = await arrange(host);
    const calls = host.calls();

    expect(await host.held(id)).toBe(cause);
    const chats = await host.chats();
    await host.bureau.maintain(Date.now() + 10 * HOUR);

    const refused = await rejectionOf(host.bureau.schedules.runNow(id));
    expect(refused).toBeInstanceOf(ScheduleChatUnavailableError);
    expect(refused).toMatchObject({ code: 'CONFLICT', reason: cause });
    expect(await rejectionOf(host.bureau.schedules.resume(id))).toMatchObject({ reason: cause });
    expect(await host.status(id)).toBe('paused');
    expect(host.calls()).toBe(calls);
    expect(await host.chats()).toEqual(chats);
  });

  it('is served as active with its blocker, and a run now as a conflict', async () => {
    const host = await openHost();
    const id = await arrange(host);
    await host.held(id);

    const view = await host.viewOf(id);
    expect(view.result).toMatchObject({ status: 'active', blocker: { kind: cause } });
    expect(JSON.stringify(view.result)).not.toContain(`"${CHAT}"`);
    const pressed = await rpc(
      host.handler,
      'bureau.schedules.runnow',
      { scheduleId: id },
      'alice-key',
    );
    expect(pressed.error?.data).toMatchObject({ weftCode: 'Conflict', reason: cause });
  });

  it('goes on in a new chat when its owner asks', async () => {
    const host = await openHost();
    const id = await arrange(host);
    await host.held(id);
    const before = await host.chats();
    const calls = host.calls();

    await host.bureau.schedules.update(id, { spec: '1h', continueChat: true });

    expect(await host.status(id)).toBe('active');
    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
    expect(await host.chats()).toEqual(before);

    // Not through the clock: the hour a refused fire was due in is spent, and time never goes back.
    await host.bureau.schedules.runNow(id);
    await host.chatCount(before.length + 1);
    expect(host.calls()).toBe(calls + 1);
    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
  });
});

describe('a hold for a schedule’s chat', () => {
  it('ends by itself when the chat is unarchived', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);

    await host.bureau.contexts.unarchive(CHAT);

    await waitUntil(async () => (await host.status(id)) === 'active');
    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
  });

  it('is ended by the next maintenance when the process stopped before it could be', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    // What a stop leaves between the write that made the chat fine and the end of the hold.
    await host.hold(id);

    await host.bureau.maintain();

    expect(await host.status(id)).toBe('active');
    expect(await host.isMarked(id)).toBe(false);
  });

  it('keeps the runs a person skips, before it and while it lasts', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const skipped = async () => {
      const schedule = await host.bureau.schedules.get(id);
      return schedule?.skippedOccurrences ?? [];
    };
    const { nextFireAt } = (await host.bureau.schedules.get(id))!;
    await host.bureau.schedules.skipNext(id);
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);
    await host.bureau.schedules.skipNext(id, undefined, nextFireAt! + HOUR);

    await host.bureau.contexts.unarchive(CHAT);
    await waitUntil(async () => (await host.status(id)) === 'active');

    expect(await skipped()).toEqual([nextFireAt!, nextFireAt! + HOUR]);
    const calls = host.calls();
    await host.bureau.maintain(nextFireAt! + 1);
    await host.idle(CHAT);
    expect(host.calls()).toBe(calls);
  });

  it('keeps a skipped run when the schedule goes on in a new chat', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const { nextFireAt } = (await host.bureau.schedules.get(id))!;
    await host.bureau.schedules.skipNext(id);
    await host.bureau.contexts.delete(CHAT);
    await host.held(id);

    await host.bureau.schedules.update(id, { spec: '1h', continueChat: true });

    expect(await host.bureau.schedules.get(id)).toMatchObject({
      status: 'active',
      skippedOccurrences: [nextFireAt!],
    });
  });

  it('gives way to a person’s pause that was asked for before it', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    // The chat is archived, and the schedule held, after the pause read the schedule.
    const engine = host.engine;
    const pause = spyOn(engine, 'pauseSchedule').mockImplementationOnce(async (...arguments_) => {
      await host.bureau.contexts.archive(CHAT);
      await host.held(id);
      return engine.pauseSchedule(...arguments_);
    });

    await host.bureau.schedules.pause(id);

    pause.mockRestore();
    expect(await host.isMarked(id)).toBe(false);
    await host.bureau.contexts.unarchive(CHAT);
    await host.bureau.maintain();
    expect(await host.status(id)).toBe('paused');
  });

  it('refuses a pause that names the revision before it', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const { revision } = (await host.bureau.schedules.get(id))!;
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);

    expect(
      await rejectionOf(host.bureau.schedules.pause(id, { expectedRevision: revision })),
    ).toBeInstanceOf(ScheduleStaleRevisionError);
    expect(await host.held(id)).toBe('chat-archived');
  });

  it.each(['resume', 'cancel'] as const)(
    'refuses a %s that names the revision before an update, which stays held',
    async (verb) => {
      const host = await openHost();
      await host.chat();
      const id = await host.schedule();
      // Held for a chat that is fine again, so the resume is refused for the revision alone.
      await host.hold(id);
      const { revision } = (await host.bureau.schedules.get(id))!;
      const { engine } = host;
      const method = verb === 'resume' ? 'resumeSchedule' : 'cancelSchedule';
      const write = engine[method].bind(engine);
      const raced = spyOn(engine, method).mockImplementationOnce(async (...arguments_) => {
        await host.bureau.schedules.update(id, { spec: '2h' });
        return write(...arguments_);
      });

      expect(
        await rejectionOf(host.bureau.schedules[verb](id, { expectedRevision: revision })),
      ).toBeInstanceOf(ScheduleStaleRevisionError);

      raced.mockRestore();
      expect(await host.isMarked(id)).toBe(true);
      expect(await host.status(id)).toBe('paused');
    },
  );

  it.each(['resume', 'runNow'] as const)(
    'comes back when the chat is archived during a %s, and no model is asked',
    async (verb) => {
      const host = await openHost();
      await host.chat();
      const id = await host.schedule();
      await host.hold(id);
      const calls = host.calls();
      const { engine } = host;
      const method = verb === 'resume' ? 'resumeSchedule' : 'triggerSchedule';
      const write = engine[method].bind(engine) as (...given: unknown[]) => Promise<never>;
      const raced = spyOn(engine, method).mockImplementationOnce(
        async (...arguments_: unknown[]) => {
          await host.bureau.contexts.archive(CHAT);
          return write(...arguments_);
        },
      );

      await host.bureau.schedules[verb](id);
      raced.mockRestore();
      await host.bureau.maintain(Date.now() + LATER);

      expect(await host.held(id)).toBe('chat-archived');
      expect(await host.isMarked(id)).toBe(true);
      expect(host.calls()).toBe(calls);
    },
  );

  it('ends with a person’s resume, so a later pause by the engine stays', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    // Held for a chat that is fine again: the resume comes before the review that would end it.
    await host.hold(id);
    await host.bureau.schedules.resume(id);
    expect(await host.isMarked(id)).toBe(false);

    await host.engine.pauseSchedule(id);
    await host.bureau.maintain();

    expect(await host.status(id)).toBe('paused');
  });

  it('ends when the schedule is cancelled', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);

    await host.bureau.schedules.cancel(id);

    expect(await host.isMarked(id)).toBe(false);
    await host.bureau.contexts.unarchive(CHAT);
    await host.bureau.maintain();
    expect(await host.status(id)).toBe('cancelled');
  });

  it('stays through a change of the cadence, and still ends by itself', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);

    await host.bureau.schedules.update(id, { spec: '2h' });
    await host.bureau.schedules.update(id, { spec: '3h' });

    expect(await host.held(id)).toBe('chat-archived');
    await host.bureau.contexts.unarchive(CHAT);
    await waitUntil(async () => (await host.status(id)) === 'active');
    expect(await host.isMarked(id)).toBe(false);
  });

  it('is carried along by an update that read the schedule before it was held', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const { engine, bureau } = host;
    const write = engine.updateSchedule.bind(engine);
    const raced = spyOn(engine, 'updateSchedule').mockImplementationOnce(async (...arguments_) => {
      await bureau.contexts.archive(CHAT);
      await host.held(id);
      return write(...arguments_);
    });

    await bureau.schedules.update(id, { spec: '2h' });

    raced.mockRestore();
    expect(await host.isMarked(id)).toBe(true);
    await bureau.contexts.unarchive(CHAT);
    await bureau.maintain();
    expect(await host.status(id)).toBe('active');
    expect((await bureau.schedules.get(id))!.intervalMs).toBe(2 * HOUR);
  });

  it('is carried along by an update that met its end and a new one, and still ends by itself', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const { engine, bureau } = host;
    await bureau.contexts.archive(CHAT);
    await host.held(id);
    // The update has read the hold when the hold ends and another begins, two revisions on.
    const write = engine.updateSchedule.bind(engine);
    const raced = spyOn(engine, 'updateSchedule').mockImplementationOnce(async (...arguments_) => {
      await bureau.contexts.unarchive(CHAT);
      await waitUntil(async () => (await host.status(id)) === 'active');
      await bureau.contexts.archive(CHAT);
      await host.held(id);
      return write(...arguments_);
    });

    await bureau.schedules.update(id, { spec: '2h' });

    raced.mockRestore();
    expect(await host.isMarked(id)).toBe(true);
    await bureau.contexts.unarchive(CHAT);
    await bureau.maintain();
    expect(await host.status(id)).toBe('active');
    expect((await bureau.schedules.get(id))!.intervalMs).toBe(2 * HOUR);
  });

  it('ends with a person’s pause that meets a resume by another host, which the pause outlasts', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.hold(id);
    const { engine } = host;
    const write = engine.pauseSchedule.bind(engine);
    const raced = spyOn(engine, 'pauseSchedule').mockImplementationOnce(async (...arguments_) => {
      await engine.resumeSchedule(id);
      return write(...arguments_);
    });

    expect(await host.bureau.schedules.pause(id)).toBe(true);

    raced.mockRestore();
    expect(await host.status(id)).toBe('paused');
    expect(await host.isMarked(id)).toBe(false);
    await host.bureau.maintain();
    expect(await host.status(id)).toBe('paused');
  });

  it.each([
    { meets: 'the end of the hold', method: 'resumeSchedule' },
    { meets: 'an update', method: 'updateSchedule' },
  ] as const)('stays ended by a person’s pause that meets $meets', async ({ method }) => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.hold(id);
    const { engine, bureau } = host;
    // The pause comes after the other one read the held schedule, and raises the revision.
    const write = engine[method].bind(engine) as (...given: unknown[]) => Promise<void>;
    const raced = spyOn(engine, method).mockImplementationOnce(async (...arguments_: unknown[]) => {
      expect(await bureau.schedules.pause(id)).toBe(true);
      return write(...arguments_);
    });

    if (method === 'updateSchedule') await bureau.schedules.update(id, { spec: '2h' });
    await bureau.maintain();

    expect(raced).toHaveBeenCalled();
    raced.mockRestore();
    await bureau.maintain();
    expect(await host.status(id)).toBe('paused');
    expect(await host.isMarked(id)).toBe(false);
    const { cronExpression, intervalMs } = (await bureau.schedules.get(id))!;
    expect({ cronExpression, intervalMs }).toEqual({
      cronExpression: undefined,
      intervalMs: method === 'updateSchedule' ? 2 * HOUR : HOUR,
    });
  });

  it.each(['resume', 'reassign'] as const)('ends with a %s in a workspace', async (verb) => {
    const host = await openHost({ workspace: WORKSPACE });
    await host.chat();
    const id = await host.schedule();
    await host.hold(id);
    const { schedules } = host.bureau;

    if (verb === 'resume') await schedules.resume(id, { actor: { principal: OWNER.alice } });
    else {
      await schedules.reassign(id, {
        administrator: OWNER.bob,
        targetOwner: OWNER.bob,
        expectedRevision: (await schedules.get(id))!.revision,
      });
    }

    expect(await host.isMarked(id)).toBe(false);
    expect(await host.status(id)).toBe(verb === 'resume' ? 'active' : 'paused');
  });

  it('ends with a person’s pause, which nothing resumes', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.bureau.contexts.archive(CHAT);
    await host.held(id);

    await host.bureau.schedules.pause(id);
    expect(await host.bureau.schedules.blocker(id)).toEqual({
      kind: 'chat-archived',
      status: 'paused',
    });
    await host.bureau.contexts.unarchive(CHAT);
    await host.bureau.schedules.update(id, { spec: '1h', continueChat: true });

    expect(await host.status(id)).toBe('paused');
    await host.bureau.schedules.resume(id);
    expect(await host.status(id)).toBe('active');
  });

  it('leaves a schedule that a person paused before the chat went as they left it', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    await host.bureau.schedules.pause(id);

    await host.bureau.contexts.delete(CHAT);

    expect(await host.bureau.schedules.blocker(id)).toEqual({
      kind: 'chat-deleted',
      status: 'paused',
    });
    await host.bureau.schedules.update(id, { spec: '1h', continueChat: true });
    expect(await host.status(id)).toBe('paused');
    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
  });

  it('is in the schedule’s history as a pause, and its end as a resume', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const seen: string[] = [];
    host.bureau.addEventListener('schedule.paused', () => seen.push('paused'));
    host.bureau.addEventListener('schedule.resumed', () => seen.push('resumed'));
    await host.bureau.contexts.delete(CHAT);
    await host.held(id);

    await host.bureau.schedules.update(id, { spec: '1h', continueChat: true });

    await waitUntil(() => seen.length === 2);
    expect(seen).toEqual(['paused', 'resumed']);
  });

  it('ends when the schedule is moved to a workflow, also after a stop halfway', async () => {
    const closing: Array<() => Promise<void>> = [];
    cleanups.push(async () => {
      for (const close of closing) await close();
    });
    const { bureau } = await serveWorkflows(closing, {
      plugins: [kit],
      maintenance: 'manual',
      agents: {
        asker: createAgent({
          name: 'asker',
          description: 'asker',
          generate: async () => ({ content: 'done', toolCalls: [] }),
        }),
      },
    });
    const chat = await bureau.tasks.start('asker', 'hello', { principal: OWNER.alice });
    await chat.result();
    const { id } = (await bureau.schedules.create({
      agentName: 'asker',
      input: 'go',
      spec: '1h',
      principal: OWNER.alice,
      sessionId: chat.contextId,
    }))!;
    const status = async () => {
      const schedule = await bureau.schedules.get(id);
      return schedule?.status;
    };
    await bureau.contexts.delete(chat.contextId);
    await waitUntil(async () => (await status()) === 'paused');
    // The host stops between the write that moves the schedule and the end of the hold.
    const engine = bureau.durableEngine()!;
    const resume = spyOn(engine, 'resumeSchedule').mockRejectedValueOnce(new Error('stopped'));

    const moved = bureau.schedules.update(id, {
      spec: '1h',
      workflowType: 'kit:echo',
      workflowInput: null,
    });
    expect(await rejectionOf(moved)).toMatchObject({ message: 'stopped' });
    resume.mockRestore();
    expect(await status()).toBe('paused');
    await bureau.maintain();

    expect(await status()).toBe('active');
    expect(await bureau.schedules.blocker(id)).toBeUndefined();
  });

  it('is told apart from a loss of authority in a workspace, and shown to the owner alone', async () => {
    const host = await openHost({ workspace: WORKSPACE });
    await host.chat();
    const id = await host.schedule();
    await host.bureau.contexts.delete(CHAT);
    await host.bureau.maintain();

    expect(await host.held(id)).toBe('chat-deleted');
    const stored = await host.storedInput(id);
    expect(stored).not.toHaveProperty('authorityHold');
    expect(await host.viewOf(id)).toMatchObject({ result: { blocker: { kind: 'chat-deleted' } } });
    expect(await host.viewOf(id, 'bob-key')).toMatchObject({ result: { id, blocker: null } });
    const resumeAs = (key: string) =>
      rpc(host.handler, 'bureau.schedules.resume', { scheduleId: id }, key);
    const owner = await resumeAs('alice-key');
    expect(owner.error?.data).toMatchObject({ weftCode: 'Conflict', reason: 'chat-deleted' });
    const other = await resumeAs('bob-key');
    expect(other.error?.data).toMatchObject({ weftCode: 'Conflict' });
    expect(JSON.stringify(other.error)).not.toMatch(/chat|deleted/u);

    await host.bureau.schedules.update(
      id,
      { spec: '1h', continueChat: true },
      { actor: { principal: OWNER.alice } },
    );
    await host.bureau.maintain();
    expect(await host.status(id)).toBe('active');
    expect(await host.isMarked(id)).toBe(false);
  });

  it('is not made for a chat that can’t be read, which keeps no schedule from its owner', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const fine = await host.schedule({ continueChat: true });
    await host.bureau.internals.kv!.set(CHAT_BODY_KEY, 'damaged');

    const listed = await rpc(host.handler, 'bureau.schedules.list', {}, 'alice-key');
    expect(listed.result).toMatchObject({
      schedules: [
        { id, status: 'active', blocker: null },
        { id: fine, status: 'active', blocker: null },
      ],
    });
    await host.bureau.schedules.pause(id);
    expect(await host.status(id)).toBe('paused');
    await host.hold(fine);
    await host.engine.resumeSchedule(id);
    await host.hold(id);
    await host.bureau.maintain();
    expect(await host.status(fine)).toBe('active');
  });
});

describe('a chat its owner deleted, given to a schedule', () => {
  it('is refused, and only its owner is told why', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule({ continueChat: true });
    await host.bureau.contexts.delete(CHAT);
    const make = (principal: string) =>
      host.bureau.schedules.create({
        agentName: 'asker',
        input: 'go',
        spec: '1h',
        sessionId: CHAT,
        principal,
      });

    expect(await rejectionOf(make(OWNER.alice))).toBeInstanceOf(ContextDeletedError);
    expect(await rejectionOf(make(OWNER.bob))).toMatchObject({
      code: 'NOT_FOUND',
      message: `Session "${CHAT}" not found`,
    });
    expect(
      await rejectionOf(host.bureau.schedules.update(id, { spec: '1h', sessionId: CHAT })),
    ).toBeInstanceOf(ContextDeletedError);
  });
});

describe('a chat of somebody else, given to a schedule', () => {
  it('is not found, whether or not its owner deleted it', async () => {
    const host = await openHost();
    await host.chat();
    const make = () =>
      host.bureau.schedules.create({
        agentName: 'asker',
        input: 'go',
        spec: '1h',
        sessionId: CHAT,
        principal: OWNER.bob,
      });
    const refusal = { code: 'NOT_FOUND', message: `Session "${CHAT}" not found` };

    expect(await rejectionOf(make())).toMatchObject(refusal);
    await host.bureau.contexts.delete(CHAT);
    expect(await rejectionOf(make())).toMatchObject(refusal);
  });
});

describe('a schedule whose chat is fine', () => {
  it('goes on in it, with no blocker and nothing written to the schedule', async () => {
    const host = await openHost();
    await host.chat();
    const id = await host.schedule();
    const { revision } = (await host.bureau.schedules.get(id))!;
    const rows = (await host.bureau.contexts.get(CHAT))!.conversationHistory.ids.length;

    await host.bureau.maintain(Date.now() + LATER);
    await waitUntil(
      async () =>
        (await host.bureau.contexts.get(CHAT))!.conversationHistory.ids.length === rows + 2,
    );

    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
    expect(await host.bureau.schedules.get(id)).toMatchObject({ status: 'active', revision });
    expect(await host.viewOf(id)).toMatchObject({ result: { status: 'active', blocker: null } });
    expect(await host.chats()).toEqual([CHAT]);
  });

  it('makes the chat it continues with its first run, and no blocker before', async () => {
    const host = await openHost();
    const id = await host.schedule({ continueChat: true });

    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
    await host.bureau.schedules.runNow(id);

    await host.chatCount(1);
    expect(await host.bureau.schedules.blocker(id)).toBeUndefined();
    expect(host.calls()).toBe(1);
  });
});
