/**
 * `BureauOptions.approvalAuthority`: who answers a run's approvals, for how long each one waits, and
 * what closes it. A person answers for work an API key began; the key does not.
 */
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
  createApprovalWorld,
  dayForKeyRuns,
  decide,
  HOUR,
  KEY_OWNER,
  memberOf,
  person,
  startAsKey,
} from './testing/approval-authority.test-support.ts';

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
      expect((await bureau.reviews.get(review.id))?.status).toBe('pending');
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
        expect((await bureau.reviews.get(id))?.status).toBe('pending');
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
    expect((await bureau.reviews.get(review.id))?.status).toBe('pending');
  });
});

describe('a mode and a grant in a run a key began', () => {
  const owner = 'owner:admin';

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
      expect((await approvalOf(second, review.runId)).id).toBe(review.id);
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
    expect((await bureau.tasks.get(review.runId))?.status).toBe('canceled');
    closed = false;
    await rejectionOf(decide(bureau, review.id, person));
    expect(charges).toEqual([]);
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
    expect((await bureau.reviews.get(review.id))?.status).toBe('approved');
    expect((await bureau.tasks.get(review.runId))?.status).toBe('completed');
  });
});
