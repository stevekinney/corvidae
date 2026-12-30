/**
 * `BureauOptions.approvalAuthority`: who answers a run's approvals, for how long each one waits, and
 * what closes it. A person answers for work an API key began; the key does not.
 */
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { ApprovalAuthority, ApprovalRun } from './approval-authority.ts';
import type { Bureau } from './bureau-types/facade.ts';
import type { PendingReview, ReviewPolicy } from './bureau-types/reviews.ts';
import {
  AGENT_KINDS,
  apiKey,
  approvalOf,
  type ApprovalWorld,
  type ApprovalWorldOptions,
  askForChild,
  askingToolbox,
  chargesOnce,
  chargeTool,
  createApprovalWorld,
  dayForKeyRuns,
  decide,
  HOUR,
  KEY_OWNER,
  memberOf,
  person,
  serveCallers,
  startAsKey,
} from './testing/expired-reviews.test-support.ts';

const MINUTE = 60_000;
const worlds: ApprovalWorld[] = [];

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

async function world(options: ApprovalWorldOptions = {}): Promise<ApprovalWorld> {
  const created = await createApprovalWorld({ authority: dayForKeyRuns, ...options });
  worlds.push(created);
  return created;
}

/** The code a refused decision is thrown with. */
async function refusalOf(work: Promise<unknown>): Promise<string | undefined> {
  return ((await rejectionOf(work)) as { code?: string }).code;
}

const untilCanceled = (bureau: Bureau, runId: string): Promise<void> =>
  waitUntil(
    async () => {
      const task = await bureau.tasks.get(runId);
      return task?.status === 'canceled';
    },
    { message: 'the task to end as canceled' },
  );

const auditedDecisions = async (bureau: Bureau, runId: string): Promise<string[]> =>
  ((await bureau.internals.auditTrail?.query({ runId })) ?? [])
    .map((record) => record.type)
    .filter((type) => /^review\..*\.(approved|denied|rejected)$/.test(type));

describe('what the host answers', () => {
  it('is asked with the run’s owner, id and agent, and how the run began', async () => {
    const asked: ApprovalRun[] = [];
    const { open } = await world({
      authority: async (run) => {
        asked.push(run);
        return dayForKeyRuns(run);
      },
    });
    const bureau = await open();
    const keyRun = await startAsKey(bureau);
    await approvalOf(bureau, keyRun);
    const own = await bureau.tasks.start('payer', 'Charge it');
    await approvalOf(bureau, own.id);

    expect(asked).toContainEqual({
      owner: KEY_OWNER,
      runId: keyRun,
      agentName: 'payer',
      startedBy: 'api-key',
    });
    expect(asked).toContainEqual({
      owner: 'anonymous:local',
      runId: own.id,
      agentName: 'payer',
      startedBy: undefined,
    });
  });

  it('is asked again at each decision', async () => {
    let accepts = false;
    const { charges, open } = await world({
      authority: async () => ({ mayAnswer: () => accepts, lifetimeMilliseconds: HOUR }),
    });
    const bureau = await open();
    const review = await approvalOf(bureau, await startAsKey(bureau));

    expect(await refusalOf(decide(bureau, review.id, person))).toBe('NOT_FOUND');
    accepts = true;
    await decide(bureau, review.id, person);

    expect(charges).toEqual([4242]);
  });

  it('leaves a run it says nothing about to its owner, for the usual time', async () => {
    const { charges, runtime, open } = await world();
    const bureau = await open();
    const first = await bureau.tasks.start('payer', 'Charge it');
    const review = await approvalOf(bureau, first.id);
    runtime.moveTo(4 * MINUTE);
    await decide(bureau, review.id, person);
    expect(charges).toEqual([4242]);

    const second = await bureau.tasks.start('payer', 'Charge it');
    await approvalOf(bureau, second.id);
    runtime.moveTo(4 * MINUTE + 6 * MINUTE);
    expect(bureau.reviews.list()).toEqual([]);
  });

  for (const [what, authority] of [
    [
      'it cannot be asked',
      async () => {
        throw new Error('The directory is not reachable');
      },
    ],
    [
      'whether a person may answer cannot be read',
      async () => ({
        mayAnswer: async () => {
          throw new Error('The directory is not reachable');
        },
      }),
    ],
  ] satisfies readonly (readonly [string, ApprovalAuthority])[]) {
    it(`refuses everyone while ${what}`, async () => {
      const { charges, open } = await world({ authority });
      const bureau = await open();
      const review = await approvalOf(bureau, await startAsKey(bureau));

      expect(await refusalOf(decide(bureau, review.id, person))).toBe('NOT_FOUND');
      expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'pending' });
      expect(charges).toEqual([]);
    });
  }

  it('is refused together with another execution engine', async () => {
    const { open } = await world();
    const error = await rejectionOf(open({ bureauOptions: { execution: {} as never } }));
    expect((error as Error).message).toContain('"options.approvalAuthority"');
    expect((error as { code?: string }).code).toBe('BAD_REQUEST');
  });
});

describe('who answers an approval', () => {
  const administrator = memberOf('admin', { manages: true });
  const administrators: ApprovalAuthority = async (run) =>
    run.startedBy === 'api-key'
      ? {
          mayAnswer: (principal) =>
            principal.method !== 'unauthenticated' &&
            principal.workspace?.capabilities.includes('workspace:manage') === true,
          lifetimeMilliseconds: 24 * HOUR,
        }
      : undefined;
  const refused = [
    ['the key that began the run', apiKey],
    ['a caller with no verified principal', undefined],
    ['a caller nobody identified', { method: 'unauthenticated' }],
    ['a member without the right', memberOf('member')],
    [
      'a key that shares an administrator’s owner',
      memberOf('service', { method: 'api-key', owner: 'owner:admin', actorKind: 'service' }),
    ],
    ['a key issued to an administrator', memberOf('admin', { method: 'api-key', manages: true })],
  ] as const;

  for (const [who, principal] of refused) {
    it(`is not ${who}, for a tool call or a child run`, async () => {
      const { charges, open } = await world({ authority: administrators });
      const bureau = await open();
      const review = await approvalOf(bureau, await startAsKey(bureau));
      const child = await askForChild(bureau, review.runId);

      for (const id of [review.id, child.id]) {
        for (const decision of ['approve', 'deny'] as const) {
          expect(await refusalOf(decide(bureau, id, principal, { decision }))).toBe('NOT_FOUND');
        }
        expect(await bureau.reviews.get(id)).toMatchObject({ status: 'pending' });
      }
      expect(charges).toEqual([]);
      expect(child.answers).toEqual([]);
      expect(await auditedDecisions(bureau, review.runId)).toEqual([]);
    });
  }

  it('is an administrator who signed in, for a tool call and a child run', async () => {
    const { charges, open } = await world({ authority: administrators });
    const bureau = await open();
    const review = await approvalOf(bureau, await startAsKey(bureau));
    const child = await askForChild(bureau, review.runId);

    await decide(bureau, child.id, administrator);
    await decide(bureau, review.id, administrator);

    expect(charges).toEqual([4242]);
    await waitUntil(() => child.answers.length === 1);
    expect(child.answers).toEqual(['approve']);
  });

  for (const [who, principal] of [
    ['no verified principal', undefined],
    ['a principal nobody identified', { method: 'unauthenticated' }],
  ] as const) {
    it(`is not a caller with ${who}, for a person’s own run or where anyone answers`, async () => {
      for (const authority of [async () => undefined, async () => ({ mayAnswer: () => true })]) {
        const { charges, open } = await world({ authority });
        const bureau = await open();
        const run = await bureau.tasks.start('payer', 'Charge it');
        const review = await approvalOf(bureau, run.id);

        expect(await refusalOf(decide(bureau, review.id, principal))).toBe('NOT_FOUND');

        expect(charges).toEqual([]);
        expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'pending' });
      }
    });
  }

  it('is never a key for a person’s own run either', async () => {
    const { charges, open } = await world();
    const bureau = await open();
    const run = await bureau.tasks.start('payer', 'Charge it', { principal: 'owner:admin' });
    const review = await approvalOf(bureau, run.id);
    const sharing = memberOf('service', { method: 'api-key', owner: 'owner:admin' });

    expect(await refusalOf(decide(bureau, review.id, sharing))).toBe('NOT_FOUND');
    expect(charges).toEqual([]);
    await decide(bureau, review.id, memberOf('admin'));
    expect(charges).toEqual([4242]);
  });

  it('still needs a matching review policy to accept an accepted person', async () => {
    const reviewPolicy: ReviewPolicy = {
      matches: (review) => review.kind === 'tool-approval',
      mayRead: () => true,
      mayDecide: () => false,
      effect: async () => undefined,
    };
    const { charges, open } = await world({ bureauOptions: { reviewPolicy } });
    const bureau = await open();
    const review = await approvalOf(bureau, await startAsKey(bureau));

    await rejectionOf(decide(bureau, review.id, person));

    expect(charges).toEqual([]);
    expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'pending' });
  });
});

describe('every path that carries a decision', () => {
  // A key's run is owned by whoever the key stands for, so these keys own the run they answer for.
  const owner = 'owner:admin';
  const callers = {
    key: memberOf('service', { method: 'api-key', owner, actorKind: 'service' }),
    'administrator-key': memberOf('admin', { method: 'api-key', owner, manages: true }),
    member: memberOf('member'),
    administrator: memberOf('admin', { manages: true }),
  };
  const administrators: ApprovalAuthority = async (run) =>
    run.startedBy === 'api-key'
      ? {
          mayAnswer: (principal) =>
            principal.method !== 'unauthenticated' &&
            principal.workspace?.capabilities.includes('workspace:manage') === true,
          lifetimeMilliseconds: 24 * HOUR,
        }
      : undefined;

  async function scene(startedBy: 'api-key' | undefined) {
    const { charges, open } = await world({ authority: administrators });
    const bureau = await open();
    const run = await bureau.tasks.start('payer', 'Charge it', { principal: owner, startedBy });
    const review = await approvalOf(bureau, run.id);
    const child = await askForChild(bureau, run.id);
    const session = await bureau.contexts.get(run.contextId);
    const served = serveCallers(bureau, callers);
    const resumeAsAgUi = async (who: string, interruptId: string) => {
      const response = await served.post(
        who,
        '/ag-ui/agents/payer/run',
        {
          threadId: session!.id,
          runId: 'resume-1',
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
          resume: [{ interruptId, status: 'resolved', payload: { decision: 'approve' } }],
        },
        { accept: 'text/event-stream' },
      );
      return response.text();
    };
    return { bureau, charges, run, review, child, served, resumeAsAgUi };
  }

  for (const startedBy of ['api-key', undefined] as const) {
    const whose = startedBy === undefined ? 'a person’s own run' : 'a run a key began';
    for (const who of ['key', 'administrator-key', 'member'] as const) {
      it(`refuses ${who} for ${whose}`, async () => {
        const { bureau, charges, run, review, child, served, resumeAsAgUi } =
          await scene(startedBy);

        for (const { id } of [review, child]) {
          const input = { id, decision: 'approve' };
          const answered = await served.rpc(who, 'bureau.reviews.resolve', input);
          expect(answered.error?.data?.httpStatus).toBe(404);
          expect(await served.mcp(who, 'bureau.reviews.resolve', input)).toContain(
            `No review with id`,
          );
          expect(await resumeAsAgUi(who, id)).not.toContain('"applied"');
        }
        for (const wait of [{ callId: 'charge-1' }, { signalName: 'child-approval' }]) {
          const input = { taskId: run.id, messageId: `m-${who}`, decision: 'approve', ...wait };
          const answered = await served.rpc(who, 'bureau.tasks.respond', input);
          expect(answered.result).toBeUndefined();
          expect(await served.mcp(who, 'bureau.tasks.respond', input)).toContain('isError');
        }

        expect(charges).toEqual([]);
        expect(child.answers).toEqual([]);
        for (const { id } of [review, child]) {
          expect(await bureau.reviews.get(id)).toMatchObject({ status: 'pending' });
        }
        expect(await auditedDecisions(bureau, run.id)).toEqual([]);
      });
    }
  }

  it('takes an administrator’s through Reviews', async () => {
    const { charges, review, child, served } = await scene('api-key');

    for (const { id } of [child, review]) {
      const answered = await served.rpc('administrator', 'bureau.reviews.resolve', {
        id,
        decision: 'approve',
      });
      expect(answered.error).toBeUndefined();
    }

    expect(charges).toEqual([4242]);
    await waitUntil(() => child.answers.length === 1);
    expect(child.answers).toEqual(['approve']);
  });

  it('takes an administrator’s through MCP', async () => {
    const { charges, review, served } = await scene('api-key');
    await served.mcp('administrator', 'bureau.reviews.resolve', {
      id: review.id,
      decision: 'approve',
    });
    expect(charges).toEqual([4242]);
  });

  it('takes the owner’s for their own run through the task', async () => {
    const { charges, run, served } = await scene(undefined);
    const answered = await served.rpc('administrator', 'bureau.tasks.respond', {
      taskId: run.id,
      messageId: 'm-1',
      decision: 'approve',
      callId: 'charge-1',
    });
    expect(answered.result).toMatchObject({ receipt: 'applied' });
    expect(charges).toEqual([4242]);
  });

  it('cancels a run nobody may answer, whichever path tried', async () => {
    for (const path of ['reviews', 'task', 'mcp', 'ag-ui'] as const) {
      let closed = false;
      const { charges, open } = await world({
        authority: async (run) => (closed ? 'closed' : administrators(run)),
      });
      const bureau = await open();
      const run = await bureau.tasks.start('payer', 'Charge it', {
        principal: owner,
        startedBy: 'api-key',
      });
      const { id } = await approvalOf(bureau, run.id);
      const served = serveCallers(bureau, callers);
      closed = true;

      if (path === 'reviews') {
        const answered = await served.rpc('administrator', 'bureau.reviews.resolve', {
          id,
          decision: 'approve',
        });
        expect(answered.error?.data?.httpStatus).toBe(404);
      } else if (path === 'task') {
        const answered = await served.rpc('administrator', 'bureau.tasks.respond', {
          taskId: run.id,
          messageId: 'm-1',
          decision: 'approve',
        });
        expect(answered.error?.data?.httpStatus).toBe(404);
      } else if (path === 'mcp') {
        await served.mcp('administrator', 'bureau.reviews.resolve', { id, decision: 'approve' });
      } else {
        await served.post(
          'administrator',
          '/ag-ui/agents/payer/run',
          {
            threadId: run.contextId,
            runId: 'resume-1',
            messages: [],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
            resume: [{ interruptId: id, status: 'resolved', payload: { decision: 'approve' } }],
          },
          { accept: 'text/event-stream' },
        );
      }

      expect(await bureau.tasks.get(run.id), path).toMatchObject({ status: 'canceled' });
      expect(bureau.reviews.list(), path).toEqual([]);
      expect(charges, path).toEqual([]);
    }
  });
});

describe('a mode and a grant in a run a key began', () => {
  const owner = 'owner:admin';

  it('are not made by a key that sets the mode of a chat it owns or shares', async () => {
    const { open } = await world({ kind: 'file' });
    const bureau = await open();
    const served = serveCallers(bureau, {
      key: memberOf('service', { method: 'api-key', owner }),
      administrator: memberOf('admin', { owner }),
    });
    const { contextId } = await bureau.tasks.start('payer', 'Charge it', { principal: owner });
    const steer = (who: string, commandId: string, permissionMode: string) =>
      served.rpc(who, 'bureau.contexts.steer', { contextId, commandId, permissionMode });
    const modeOf = async (id: string) => {
      const steering = await bureau.contexts.steering(id);
      return steering?.permissionMode ?? null;
    };
    const accepted = { result: { outcome: 'accepted' } };

    expect(await steer('key', 'c-1', 'allow-all')).toMatchObject({
      result: { outcome: 'rejected', failure: { reason: 'policy-denied' } },
    });
    expect(await modeOf(contextId)).toBeNull();
    expect(await steer('key', 'c-2', 'read-only')).toMatchObject(accepted);
    expect(await steer('administrator', 'c-3', 'allow-all')).toMatchObject(accepted);

    // A branch a key makes of that chat asks as `on-changes`; one the person makes keeps the mode.
    const branch = async (who: string) => {
      const { result } = await served.rpc(who, 'bureau.contexts.fork', {
        contextId,
        commandId: `fork-${who}`,
        throughMessageId: null,
      });
      return modeOf(result.contextId);
    };
    expect(await branch('key')).toBeNull();
    expect(await branch('administrator')).toBe('allow-all');
  });

  for (const loosened of ['is set to allow everything', 'remembers the tool'] as const) {
    it(`do not skip its approval in a chat that ${loosened}`, async () => {
      const { charges, open } = await world({ kind: 'file' });
      const bureau = await open();
      const first = await bureau.tasks.start('payer', 'Charge it', { principal: owner });
      const { contextId } = first;
      const asked = await approvalOf(bureau, first.id);
      await decide(bureau, asked.id, memberOf('admin'), {
        remember: loosened === 'remembers the tool',
      });
      if (loosened === 'is set to allow everything') {
        const steered = await bureau.contexts.steer(contextId, {
          id: 'allow-all',
          principal: owner,
          requestedValue: { target: 'permission-mode', override: 'allow-all' },
        });
        expect(steered.outcome).toBe('accepted');
      }
      charges.length = 0;

      // The person's own run there does not ask.
      const own = await bureau.tasks.start('payer', 'Charge it', { principal: owner, contextId });
      await own.result();
      expect(charges).toEqual([4242]);

      // A key's run in the same chat does, though both have one owner.
      const theirs = await bureau.tasks.start('payer', 'Charge it', {
        principal: owner,
        contextId,
        startedBy: 'api-key',
      });
      await approvalOf(bureau, theirs.id);
      expect(charges).toEqual([4242]);
    });
  }

  it('gain nothing from a person who asks to remember its approval', async () => {
    const { charges, open } = await world({ kind: 'file' });
    const bureau = await open();
    const key = { principal: KEY_OWNER, startedBy: 'api-key' as const };
    const first = await bureau.tasks.start('payer', 'Charge it', key);
    const review = await approvalOf(bureau, first.id);

    const resolved = await decide(bureau, review.id, person, { remember: true });

    expect(charges).toEqual([4242]);
    expect(resolved).not.toHaveProperty('remembered');
    const session = await bureau.contexts.get(first.contextId);
    expect(session?.metadata['approvalGrants']).toBeUndefined();
    const second = await bureau.tasks.start('payer', 'Charge it', {
      ...key,
      contextId: first.contextId,
    });
    await approvalOf(bureau, second.id);
  });
});

describe('how long an approval waits', () => {
  for (const kind of AGENT_KINDS) {
    it(`is decided 23 hours after a ${kind} agent asked`, async () => {
      const { charges, runtime, agentName, open } = await world({ kind });
      const bureau = await open();
      const review = await approvalOf(bureau, await startAsKey(bureau, agentName));

      runtime.moveTo(23 * HOUR);
      await decide(bureau, review.id, person);

      expect(charges).toEqual([4242]);
    });

    it(`is decided 23 hours after a ${kind} agent asked, over a restart`, async () => {
      const { charges, runtime, agentName, open } = await world({ kind });
      const first = await open();
      const review = await approvalOf(first, await startAsKey(first, agentName));

      runtime.moveTo(23 * HOUR);
      const second = await open();
      expect(await approvalOf(second, review.runId)).toMatchObject({ id: review.id });
      await decide(second, review.id, person);

      expect(charges).toEqual([4242]);
    });

    it(`is over 25 hours after a ${kind} agent asked`, async () => {
      const { charges, runtime, agentName, open } = await world({ kind });
      const bureau = await open();
      const review = await approvalOf(bureau, await startAsKey(bureau, agentName));

      runtime.moveTo(25 * HOUR);

      expect(bureau.reviews.list()).toEqual([]);
      await rejectionOf(decide(bureau, review.id, person));
      expect(charges).toEqual([]);
    });

    it(`starts again when an approved call of a ${kind} agent asks again`, async () => {
      const { charges, runtime, agentName, open } = await world({ kind, asksAgain: true });
      const bureau = await open();
      const review = await approvalOf(bureau, await startAsKey(bureau, agentName));
      runtime.moveTo(23 * HOUR);
      await decide(bureau, review.id, person);
      expect(charges).toEqual([]);
      const again = (await approvalOf(bureau, review.runId)) as PendingReview & { round?: number };
      expect(again.round).toBe(1);

      runtime.moveTo((23 + 23) * HOUR);
      await decide(bureau, again.id, person);

      expect(charges).toEqual([4242]);
    });
  }

  it('is as long as the child waits, past the lifetime of a tool call', async () => {
    const { runtime, open } = await world();
    const bureau = await open();
    const { runId } = await approvalOf(bureau, await startAsKey(bureau));
    const child = await askForChild(bureau, runId);

    runtime.moveTo(25 * HOUR);
    expect(bureau.reviews.list().map((review) => review.id)).toEqual([child.id]);
    await decide(bureau, child.id, person);

    await waitUntil(() => child.answers.length === 1);
    expect(child.answers).toEqual(['approve']);
  });

  it('ends for a child when the Bureau restarts', async () => {
    const { open } = await world();
    const first = await open();
    const { runId } = await approvalOf(first, await startAsKey(first));
    const child = await askForChild(first, runId);

    const second = await open();

    expect(second.reviews.list().map((review) => review.id)).not.toContain(child.id);
    expect(await refusalOf(decide(second, child.id, person))).toBe('NOT_FOUND');
  });
});

describe('a run nobody may answer', () => {
  it('ends canceled with its approval closed when an answer is tried', async () => {
    let closed = false;
    const { charges, open } = await world({
      authority: async (run) => (closed ? 'closed' : dayForKeyRuns(run)),
    });
    const bureau = await open();
    const review = await approvalOf(bureau, await startAsKey(bureau));
    closed = true;

    expect(await refusalOf(decide(bureau, review.id, person))).toBe('NOT_FOUND');

    expect(bureau.reviews.list()).toEqual([]);
    expect(await bureau.tasks.get(review.runId)).toMatchObject({ status: 'canceled' });
    closed = false;
    await rejectionOf(decide(bureau, review.id, person));
    expect(charges).toEqual([]);
  });

  for (const kind of AGENT_KINDS) {
    it(`ends canceled when it asks after that, for a ${kind} agent`, async () => {
      let closed = false;
      const working = Promise.withResolvers<void>();
      const called = Promise.withResolvers<void>();
      const charge = chargesOnce();
      const { agentName, charges, open } = await world({
        kind,
        authority: async (run) => (closed ? 'closed' : dayForKeyRuns(run)),
        generate: async (context) => {
          called.resolve();
          await working.promise;
          return charge(context);
        },
      });
      const bureau = await open();
      const runId = await startAsKey(bureau, agentName);
      await called.promise;
      closed = true;
      await bureau.internals.approvals!.closeUnanswerable();
      working.resolve();

      await untilCanceled(bureau, runId);
      expect(bureau.reviews.list()).toEqual([]);
      expect(charges).toEqual([]);
    });
  }

  it('ends canceled when its child asks after that', async () => {
    let closed = false;
    const { open } = await world({
      authority: async (run) => (closed ? 'closed' : dayForKeyRuns(run)),
      generate: async ({ signal }) => {
        await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('stopped')));
        });
        return { content: '', toolCalls: [] };
      },
    });
    const bureau = await open();
    const runId = await startAsKey(bureau);
    closed = true;

    const answer = await bureau.childApprovals.request({
      parentRunId: runId,
      childRunId: 'codex-1',
      requestId: '7',
      protocol: 'codex',
      action: 'command',
      command: 'ls',
      cwd: '/work',
      reason: 'look around',
      prompt: 'Codex asks to run ls',
      signal: new AbortController().signal,
    });

    expect(answer).toBe('closed');
    expect(bureau.reviews.list()).toEqual([]);
    await untilCanceled(bureau, runId);
  });

  it('waits when who answers cannot be read as it asks', async () => {
    let reachable = true;
    const { open } = await world({
      authority: async (run) => {
        if (!reachable) throw new Error('The directory is not reachable');
        return dayForKeyRuns(run);
      },
    });
    const bureau = await open();
    reachable = false;
    const review = await approvalOf(bureau, await startAsKey(bureau));
    reachable = true;

    await decide(bureau, review.id, person);

    expect(await bureau.tasks.get(review.runId)).toMatchObject({ status: 'completed' });
  });

  it('keeps a decision that landed first', async () => {
    let closed = false;
    const { charges, open } = await world({
      authority: async (run) => (closed ? 'closed' : dayForKeyRuns(run)),
    });
    const bureau = await open();
    const review = await approvalOf(bureau, await startAsKey(bureau));
    await decide(bureau, review.id, person);
    closed = true;

    expect(await refusalOf(decide(bureau, review.id, person, { decision: 'deny' }))).toBe(
      'NOT_FOUND',
    );

    expect(charges).toEqual([4242]);
    expect(await bureau.reviews.get(review.id)).toMatchObject({ status: 'approved' });
    expect(await bureau.tasks.get(review.runId)).toMatchObject({ status: 'completed' });
  });

  for (const restarted of [false, true]) {
    it(`is closed by the host ${restarted ? 'once it starts again' : 'while it runs'}, and no other is`, async () => {
      let closed: string | undefined;
      const { charges, open } = await world({
        authority: async (run) => (run.runId === closed ? 'closed' : dayForKeyRuns(run)),
      });
      const first = await open();
      const refused = await approvalOf(first, await startAsKey(first));
      const kept = await approvalOf(first, await startAsKey(first));
      const theirs = await first.tasks.start('payer', 'Charge it');
      const own = await approvalOf(first, theirs.id);
      closed = refused.runId;
      const bureau = restarted ? await open() : first;

      await bureau.internals.approvals!.closeUnanswerable();

      expect(await bureau.tasks.get(refused.runId)).toMatchObject({ status: 'canceled' });
      expect(await bureau.reviews.get(refused.id)).toMatchObject({ status: 'canceled' });
      const waiting = await bureau.reviews.listPending();
      expect(new Set(waiting.map((review) => review.id))).toEqual(new Set([kept.id, own.id]));
      expect(charges).toEqual([]);
    });
  }

  it('is closed by maintenance when another Bureau on its storage ends who may answer', async () => {
    const CUT_OFF = 'test-cut-off';
    const storage = new MemoryStorage();
    const shared = textValueStore(storage);
    const authority: ApprovalAuthority = async (run) =>
      (await shared.get(CUT_OFF)) === run.runId ? 'closed' : dayForKeyRuns(run);
    const here = await world({ storage, authority });
    const there = await world({ storage, authority });
    const bureau = await here.open();
    const refused = await approvalOf(bureau, await startAsKey(bureau));
    const kept = await approvalOf(bureau, await startAsKey(bureau));
    const other = await there.open();

    await other.internals.kv!.set(CUT_OFF, refused.runId);
    expect(await bureau.reviews.get(refused.id)).toMatchObject({ status: 'pending' });
    await bureau.maintain();

    expect(await bureau.reviews.get(refused.id)).toMatchObject({ status: 'canceled' });
    expect(await bureau.tasks.get(refused.runId)).toMatchObject({ status: 'canceled' });
    expect(await bureau.reviews.get(kept.id)).toMatchObject({ status: 'pending' });
    expect(here.charges).toEqual([]);
  });

  it('is closed when its task is canceled already and its review still waits', async () => {
    const { runtime, open } = await world();
    const charges: number[] = [];
    // It goes on past the call that asks, so the Bureau stops with its turn unfinished.
    const goesOn = () =>
      createAgent({
        name: 'goes-on',
        toolbox: askingToolbox(chargeTool(charges), runtime),
        generate: async ({ step, signal }) => {
          if (step === 0) {
            return {
              content: 'Asking first.',
              toolCalls: [{ id: 'charge-1', name: 'charge-card', arguments: { cents: 4242 } }],
            };
          }
          await new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('stopped')));
          });
          return { content: '', toolCalls: [] };
        },
      });
    const first = await open({ bureauOptions: { agents: { 'goes-on': goesOn() } } });
    const review = await approvalOf(first, await startAsKey(first, 'goes-on'));
    const bureau = await open({ bureauOptions: { agents: { 'goes-on': goesOn() } } });
    await waitUntil(
      async () => {
        const task = await bureau.tasks.get(review.runId);
        return task?.status === 'canceled';
      },
      { message: 'the interrupted task to be canceled' },
    );
    expect(await bureau.reviews.listPending()).toMatchObject([{ id: review.id }]);

    await bureau.internals.approvals!.closeUnanswerable();

    expect(await bureau.reviews.listPending()).toEqual([]);
    expect(await refusalOf(decide(bureau, review.id, person))).toBe('NOT_FOUND');
    expect(charges).toEqual([]);
  });
});
