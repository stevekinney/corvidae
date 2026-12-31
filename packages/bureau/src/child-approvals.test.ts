/**
 * COR-3132: a child run that is not an Operative agent puts its approvals to a person through
 * `bureau.childApprovals`. Each approval is a `human-wait` review of the parent run, read and
 * answered under the parent run's owner, and it answers the tool call that waits on it.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  type ChildApprovalOutcome,
  type ChildApprovalRequest,
  createAgent,
  type GenerateFunction,
  stopWhen,
} from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { createToolbox, type Toolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';

import type { AgentDefinitions } from './agent-catalog';
import { createMemoryAssetStorage } from './assets/storage';
import { BureauError } from './bureau-errors';
import type { Bureau } from './bureau-types/facade';
import { createBureau } from './create-bureau';
import { createBureauHandler } from './http/create-bureau-handler.ts';
import {
  createSqliteStorageFixture,
  type PersistentBureauStorageFixture,
} from './test/storage-fixtures';

const OWNER = 'api-key:tester';
const OWNER_KEY = 'owner-key';
const OTHER_KEY = 'other-key';
const OPERATOR_KEY = 'operator-key';
const keys: Record<string, Parameters<typeof principalFromApiKey>[0]> = {
  [OWNER_KEY]: { subject: 'tester', scopes: [] },
  [OTHER_KEY]: { subject: 'stranger', scopes: [] },
  [OPERATOR_KEY]: { subject: 'ops', scopes: ['bureau.reviews:read', 'bureau.reviews:resolve'] },
};
const authentication = {
  resolveApiKeyPrincipal: async (key: string) =>
    key in keys ? principalFromApiKey(keys[key]!) : null,
  auditSink: () => undefined,
};

const bureaus: Bureau<AgentDefinitions>[] = [];
const databases: PersistentBureauStorageFixture[] = [];
afterEach(async () => {
  for (const bureau of bureaus.splice(0)) await bureau.dispose();
  for (const database of databases.splice(0)) await database.dispose();
});

/** The agent that parks on a question, so its run stays live for the children to belong to. */
const parkingGenerate: GenerateFunction = async (context) =>
  context.step === 0
    ? {
        content: '',
        toolCalls: [
          {
            id: 'call-1',
            name: 'requestHumanInput',
            arguments: { signalName: 'answer', prompt: 'Which environment?' },
          },
        ],
      }
    : { content: 'thanks', toolCalls: [] };

function parkingAgent() {
  return createAgent({
    generate: parkingGenerate,
    toolbox: createToolbox([]) as unknown as Toolbox,
    stopWhen: stopWhen.some(stopWhen.toolCalled('requestHumanInput'), stopWhen.noToolCalls()),
  });
}

/** A Bureau and a run of `principal`, which is the parent of every child below. */
async function bureauWithParentRun(storage: Storage = new MemoryStorage(), principal = OWNER) {
  const bureau = await createBureau<AgentDefinitions>({
    assets: { storage: createMemoryAssetStorage() },
    id: 'child-approvals-bureau',
    agents: { asker: parkingAgent() },
    storage,
    durable: true,
  });
  bureaus.push(bureau);
  const run = await bureau.tasks.start('asker', 'deploy', { principal });
  await waitUntil(() => bureau.reviews.list().some((review) => review.runId === run.id), {
    message: 'the parent run to park',
  });
  return { bureau, run, parentRunId: run.id };
}

type Parent = Awaited<ReturnType<typeof bureauWithParentRun>>;

/** What a tool such as the Codex one hands the gate. */
function approvalRequest(
  parent: Parent,
  overrides: Partial<ChildApprovalRequest> = {},
  signal: AbortSignal = new AbortController().signal,
): ChildApprovalRequest {
  return {
    parentRunId: parent.parentRunId,
    childRunId: 'codex-1',
    requestId: '7',
    protocol: 'codex',
    action: 'command',
    command: 'rm -rf build',
    cwd: '/work/app',
    reason: 'clean the output',
    prompt: 'Codex asks to run rm -rf build in /work/app: clean the output',
    signal,
    ...overrides,
  };
}

/** Asks the gate and keeps what it answers, so a test can read it once the review is decided. */
function ask(parent: Parent, request: ChildApprovalRequest) {
  const outcome: { settled: ChildApprovalOutcome | undefined } = { settled: undefined };
  const promise = parent.bureau.childApprovals.request(request).then((value) => {
    outcome.settled = value;
    return value;
  });
  return { promise, outcome };
}

const reviewIdOf = (parent: Parent, childRunId = 'codex-1', requestId = '7') =>
  `child-approval:${parent.parentRunId}:${childRunId}:${requestId}`;

function childReviews(parent: Parent) {
  return parent.bureau.reviews.list().filter((review) => review.id.startsWith('child-approval:'));
}

async function auditTypes(parent: Parent): Promise<string[]> {
  const records =
    (await parent.bureau.internals.auditTrail?.query({ runId: parent.parentRunId })) ?? [];
  return records.map((record) => record.type).filter((type) => type.startsWith('review.'));
}

describe('a child run approval is a human-wait review of the parent run', () => {
  it('lists, and reads, a review with the id, shape and child fields the wire pins', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    const [listed] = childReviews(parent);
    expect(listed).toMatchObject({
      kind: 'human-wait',
      id: `child-approval:${parent.parentRunId}:codex-1:7`,
      runId: parent.parentRunId,
      signalName: 'child-approval',
      prompt: 'Codex asks to run rm -rf build in /work/app: clean the output',
      status: 'pending',
      child: {
        childRunId: 'codex-1',
        protocol: 'codex',
        action: 'command',
        command: 'rm -rf build',
        cwd: '/work/app',
        reason: 'clean the output',
      },
    });
    // A per-run query holds it too, beside the parent's own question.
    const ofRun = await parent.bureau.reviews.pendingOf(parent.parentRunId);
    expect(ofRun.map((review) => review.id)).toContain(reviewIdOf(parent));
    expect(ofRun.some((review) => review.id.startsWith('human-wait:'))).toBe(true);
    // The review belongs to the parent's session and agent, as the parent's own question does.
    const own = parent.bureau.reviews
      .list()
      .find(
        (review) =>
          review.runId === parent.parentRunId &&
          review.kind === 'human-wait' &&
          review.child === undefined,
      );
    expect(own?.agentName).toBe('asker');
    expect(own?.sessionId).toEqual(expect.any(String));
    expect(listed?.agentName).toBe('asker');
    expect(listed?.sessionId).toBe(own?.sessionId);
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      id: listed?.id,
      status: 'pending',
      child: { childRunId: 'codex-1' },
    });

    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'deny',
      principal: OWNER,
    });
    await promise;
  });

  it('announces the review to the parent run owner, and refuses a request with no parent run or an id already open', async () => {
    const parent = await bureauWithParentRun();
    const announced: Array<{ reviewId: string; runId: string; principal: string }> = [];
    parent.bureau.addEventListener('review.requested', (event) => {
      announced.push({
        reviewId: event.reviewId,
        runId: event.runId,
        principal: event.principal,
      });
    });
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    expect(announced.filter((entry) => entry.reviewId.startsWith('child-approval:'))).toEqual([
      { reviewId: reviewIdOf(parent), runId: parent.parentRunId, principal: OWNER },
    ]);
    expect(
      await rejectionOf(parent.bureau.childApprovals.request(approvalRequest(parent))),
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(
      await rejectionOf(
        parent.bureau.childApprovals.request(approvalRequest(parent, { parentRunId: '' })),
      ),
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(childReviews(parent)).toHaveLength(1);

    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'deny',
      principal: OWNER,
    });
    await promise;
  });

  it('names no command, directory or reason the child did not give', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(
      parent,
      approvalRequest(parent, {
        action: 'file-change',
        command: undefined,
        cwd: undefined,
        reason: undefined,
        requestId: 'req-9',
      }),
    );
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    const [listed] = childReviews(parent);
    expect(listed).toMatchObject({ child: { childRunId: 'codex-1', action: 'file-change' } });
    expect(Object.keys((listed as { child: object }).child).toSorted()).toEqual([
      'action',
      'childRunId',
      'protocol',
    ]);

    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent, 'codex-1', 'req-9'),
      decision: 'deny',
      principal: OWNER,
    });
    await promise;
  });
});

describe('the outcome matrix, Bureau side', () => {
  it('approval, person approves: the child hears approve, the review reads approved and the audit says so', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    const result = await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'approve',
      principal: OWNER,
    });

    expect(result).toMatchObject({ kind: 'human-wait', decision: 'approve' });
    expect(await promise).toBe('approve');
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      status: 'approved',
      resolvedBy: OWNER,
      child: { childRunId: 'codex-1', command: 'rm -rf build' },
    });
    expect(await auditTypes(parent)).toContain('review.human-wait.approved');
    expect(childReviews(parent)).toEqual([]);
  });

  it('approval, person denies: the child hears deny and the review reads denied', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'deny',
      principal: OWNER,
    });

    expect(await promise).toBe('deny');
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({ status: 'denied' });
    expect(await auditTypes(parent)).toContain('review.human-wait.denied');
  });

  it('returns a denial reason to a detailed child decision', async () => {
    const parent = await bureauWithParentRun();
    const detailedGate = parent.bureau.childApprovals.requestDecision;
    if (detailedGate === undefined) throw new Error('Expected detailed child decisions.');
    const decision = detailedGate(approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'deny',
      principal: OWNER,
      reason: 'Keep the reviewed draft.',
    });
    expect(await decision).toEqual({ outcome: 'deny', reason: 'Keep the reviewed draft.' });
  });

  it('approval, person rejects: the child hears deny and the review reads rejected, with its reason', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    const refusal = await rejectionOf(
      parent.bureau.reviews.resolve({
        id: reviewIdOf(parent),
        decision: 'reject',
        principal: OWNER,
      }),
    );
    expect(refusal).toMatchObject({ code: 'BAD_REQUEST' });
    expect(childReviews(parent)).toHaveLength(1);

    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'reject',
      principal: OWNER,
      reason: 'not in this repository',
    });

    expect(await promise).toBe('deny');
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      status: 'rejected',
      resolutionReason: 'not in this repository',
    });
  });

  it('approval, never answered: the review stays pending and the request does not settle', async () => {
    const parent = await bureauWithParentRun();
    const { outcome } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    // A negative assertion: nothing may settle the request while a person has yet to answer.
    await quietFor(25);

    expect(outcome.settled).toBeUndefined();
    expect(childReviews(parent)).toHaveLength(1);
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      status: 'pending',
    });
  });

  it('the turn ends: the child closes the review, which reads canceled and answers no one', async () => {
    const parent = await bureauWithParentRun();
    const turn = new AbortController();
    const { promise } = ask(parent, approvalRequest(parent, {}, turn.signal));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    turn.abort();

    expect(await promise).toBe('closed');
    // The request settles after the closing is recorded, so the review is already read as closed.
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      status: 'canceled',
      child: { childRunId: 'codex-1' },
    });
    expect(childReviews(parent)).toEqual([]);
    expect(await auditTypes(parent)).toContain('review.human-wait.canceled');
  });

  it('a request whose turn has already ended opens no review', async () => {
    const parent = await bureauWithParentRun();
    const turn = new AbortController();
    turn.abort();

    expect(
      await parent.bureau.childApprovals.request(approvalRequest(parent, {}, turn.signal)),
    ).toBe('closed');
    expect(childReviews(parent)).toEqual([]);
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toBeUndefined();
  });

  it('an answer after the turn ended is NOT_FOUND: nothing reaches the child and no decision is audited', async () => {
    const parent = await bureauWithParentRun();
    const turn = new AbortController();
    const { promise } = ask(parent, approvalRequest(parent, {}, turn.signal));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    turn.abort();
    expect(await promise).toBe('closed');

    const refusal = await rejectionOf(
      parent.bureau.reviews.resolve({
        id: reviewIdOf(parent),
        decision: 'approve',
        principal: OWNER,
      }),
    );

    expect(refusal).toBeInstanceOf(BureauError);
    expect(refusal).toMatchObject({ code: 'NOT_FOUND' });
    expect(await auditTypes(parent)).toEqual(['review.human-wait.canceled']);
    expect(await parent.bureau.reviews.get(reviewIdOf(parent))).toMatchObject({
      status: 'canceled',
    });
  });

  it('a second answer to a decided review is NOT_FOUND and decides nothing again', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    const input = { id: reviewIdOf(parent), principal: OWNER };

    const [first, second] = await Promise.allSettled([
      parent.bureau.reviews.resolve({ ...input, decision: 'approve' }),
      parent.bureau.reviews.resolve({ ...input, decision: 'deny' }),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'NOT_FOUND' } });
    expect(await promise).toBe('approve');
    expect(await auditTypes(parent)).toEqual(['review.human-wait.approved']);
  });

  it('refuses to remember an answer, and leaves the review pending', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });

    const refusal = await rejectionOf(
      parent.bureau.reviews.resolve({
        id: reviewIdOf(parent),
        decision: 'approve',
        principal: OWNER,
        remember: true,
      }),
    );

    expect(refusal).toMatchObject({ code: 'BAD_REQUEST' });
    expect(childReviews(parent)).toHaveLength(1);
    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'deny',
      principal: OWNER,
    });
    await promise;
  });

  it('keeps the decided review with its child fields in the resolved-review record', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    await parent.bureau.reviews.resolve({
      id: reviewIdOf(parent),
      decision: 'approve',
      principal: OWNER,
    });
    await promise;

    const resolved = await parent.bureau.reviews.listResolved();

    expect(resolved).toMatchObject([
      {
        decision: 'approve',
        decidedBy: OWNER,
        review: {
          kind: 'human-wait',
          id: reviewIdOf(parent),
          signalName: 'child-approval',
          child: {
            childRunId: 'codex-1',
            protocol: 'codex',
            action: 'command',
            command: 'rm -rf build',
            cwd: '/work/app',
            reason: 'clean the output',
          },
        },
      },
    ]);
  });

  it('Bureau restarts mid-turn: the journal entry survives, the review does not, and its id is NOT_FOUND', async () => {
    const database = createSqliteStorageFixture();
    databases.push(database);
    const first = await bureauWithParentRun(database.storage);
    const key = { parentRunId: first.parentRunId, operationKey: 'run-1:step-0:tool-0:codex' };
    await first.bureau.peerCalls.write(key, {
      taskId: 'thread-1',
      contextId: '',
      requestDigest: 'digest-1',
    });
    ask(first, approvalRequest(first));
    await waitUntil(() => childReviews(first).length === 1, { message: 'the review to list' });
    await first.bureau.dispose();
    bureaus.splice(bureaus.indexOf(first.bureau), 1);

    const restarted = await createBureau<AgentDefinitions>({
      assets: { storage: createMemoryAssetStorage() },
      id: 'child-approvals-bureau',
      agents: { asker: parkingAgent() },
      storage: await database.reopen(),
      durable: true,
    });
    bureaus.push(restarted);

    expect(await restarted.peerCalls.read(key)).toEqual({
      taskId: 'thread-1',
      contextId: '',
      requestDigest: 'digest-1',
    });
    expect(restarted.reviews.list().filter((r) => r.id.startsWith('child-approval:'))).toEqual([]);
    const refusal = await rejectionOf(
      restarted.reviews.resolve({
        id: `child-approval:${first.parentRunId}:codex-1:7`,
        decision: 'approve',
        principal: OWNER,
      }),
    );
    expect(refusal).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('who reaches a child approval: the parent run owner rule', () => {
  async function call(
    key: string,
    handler: (request: Request) => Promise<Response>,
    method: string,
    params: unknown,
  ) {
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-API-Key': key },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return (await response.json()) as {
      result?: Record<string, unknown>;
      error?: { code: number; data?: { httpStatus?: number } };
    };
  }

  it('serves that nobody can tell whether a command changes a folder of the host’s own', async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent, { hostFolder: 'unknown' }));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    const handler = createBureauHandler(parent.bureau, { authentication });
    const id = reviewIdOf(parent);

    const { result } = await call(OWNER_KEY, handler, 'bureau.reviews.get', { id });
    expect(result).toMatchObject({ child: { hostFolder: 'unknown' } });

    await parent.bureau.reviews.resolve({ id, decision: 'deny', principal: OWNER });
    await promise;
  });

  it('serves what happens to each file, and where', async () => {
    const parent = await bureauWithParentRun();
    const changes = [
      { path: 'notes.md', diff: '+new', movePath: '/elsewhere/notes.md' },
      { path: 'other.md', diff: 'new', kind: 'add' as const },
      { path: 'last.md', diff: '+new' },
    ];
    const yes = true as const;
    const place = { insideFolder: yes, hostFolder: yes, grantRoot: '/elsewhere' };
    const { promise } = ask(
      parent,
      approvalRequest(parent, { action: 'file-change', changes, fileCount: 3, ...place }),
    );
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    const handler = createBureauHandler(parent.bureau, { authentication });
    const id = reviewIdOf(parent);

    const { result } = await call(OWNER_KEY, handler, 'bureau.reviews.get', { id });
    expect(result).toMatchObject({ child: { ...place, changes } });

    await parent.bureau.reviews.resolve({ id, decision: 'deny', principal: OWNER });
    await promise;
  });

  it("serves the review to its parent run's owner and to an operator, and to no other caller", async () => {
    const parent = await bureauWithParentRun();
    const { promise } = ask(parent, approvalRequest(parent));
    await waitUntil(() => childReviews(parent).length === 1, { message: 'the review to list' });
    const id = reviewIdOf(parent);
    const handler = createBureauHandler(parent.bureau, { authentication });

    const owned = await call(OWNER_KEY, handler, 'bureau.reviews.get', { id });
    expect(owned.result).toMatchObject({
      source: 'bureau',
      id,
      kind: 'human-wait',
      runId: parent.parentRunId,
      signalName: 'child-approval',
      status: 'pending',
      child: {
        childRunId: 'codex-1',
        protocol: 'codex',
        action: 'command',
        command: 'rm -rf build',
        cwd: '/work/app',
        reason: 'clean the output',
      },
    });
    const ownersList = await call(OWNER_KEY, handler, 'bureau.reviews.list', {});
    expect(JSON.stringify(ownersList.result)).toContain(id);

    // Another caller reads what an id that matches nothing reads: not found, and nothing listed.
    const unknown = await call(OTHER_KEY, handler, 'bureau.reviews.get', { id: 'no-such' });
    const stranger = await call(OTHER_KEY, handler, 'bureau.reviews.get', { id });
    expect(stranger.error?.data?.httpStatus).toBe(404);
    expect(stranger.error?.code).toBe(unknown.error?.code);
    const strangerResolve = await call(OTHER_KEY, handler, 'bureau.reviews.resolve', {
      id,
      decision: 'approve',
    });
    expect(strangerResolve.error?.data?.httpStatus).toBe(404);
    const strangersList = await call(OTHER_KEY, handler, 'bureau.reviews.list', {});
    expect(JSON.stringify(strangersList.result)).not.toContain(id);
    // The refusals left the review pending and the child waiting.
    expect(childReviews(parent)).toHaveLength(1);

    const operator = await call(OPERATOR_KEY, handler, 'bureau.reviews.get', { id });
    expect(operator.result).toMatchObject({ id, child: { childRunId: 'codex-1' } });

    // `remember` is a tool approval's grant: refused, and the review is still pending.
    const remembered = await call(OWNER_KEY, handler, 'bureau.reviews.resolve', {
      id,
      decision: 'approve',
      remember: true,
    });
    expect(remembered.error?.data?.httpStatus).toBe(422);
    expect(childReviews(parent)).toHaveLength(1);

    const decided = await call(OWNER_KEY, handler, 'bureau.reviews.resolve', {
      id,
      decision: 'approve',
    });
    expect(decided.result).toMatchObject({ id, kind: 'human-wait', decision: 'approve' });
    expect(await promise).toBe('approve');
    const resolved = await call(OWNER_KEY, handler, 'bureau.reviews.get', { id });
    expect(resolved.result).toMatchObject({
      status: 'approved',
      child: { childRunId: 'codex-1' },
      resolution: { decision: 'approve' },
    });
  });
});

describe('the journal entry a Codex delegation writes', () => {
  it('round-trips a thread id as the task id, with no context', async () => {
    const parent = await bureauWithParentRun();
    const key = { parentRunId: parent.parentRunId, operationKey: 'run-1:step-0:tool-0:codex' };

    await parent.bureau.peerCalls.write(key, {
      taskId: 'thread-abc',
      contextId: '',
      requestDigest: 'digest-abc',
    });

    expect(await parent.bureau.peerCalls.read(key)).toEqual({
      taskId: 'thread-abc',
      contextId: '',
      requestDigest: 'digest-abc',
    });
  });
});
