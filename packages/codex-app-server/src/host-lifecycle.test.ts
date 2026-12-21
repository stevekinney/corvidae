import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CodexApprovalHandlers, CommandExecutionRequestApprovalParams } from './approvals.ts';
import { CodexHostUnavailableError } from './errors.ts';
import type { CodexCatalogIdentity } from './host-catalog-store.ts';
import {
  createCodexActiveTurns,
  createCodexHostLifecycle,
  type CodexConnectMode,
  type CodexLifecycleClient,
  type CodexTrackableTurn,
} from './host-lifecycle.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

const ready: CodexCatalogIdentity = {
  account: 'account-alpha',
  revision: 'revision-one',
  billing: 'plan-token',
  executableVersion: PINNED_CODEX_VERSION,
};

class FakeClient implements CodexLifecycleClient {
  readonly closed: Promise<void>;
  closes = 0;
  readonly #finish: () => void;
  constructor() {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    this.#finish = resolve;
  }
  async close(): Promise<void> {
    this.closes += 1;
    this.#finish();
  }
  /** The child ends by itself. */
  exit(): void {
    this.#finish();
  }
}

let homeCounter = 0;

function lifecycleFixture(turns = createCodexActiveTurns(), home?: string) {
  const calls: { mode: CodexConnectMode; billing: string; home: string }[] = [];
  const clients: FakeClient[] = [];
  const state = { identity: ready, gate: undefined as PromiseWithResolvers<void> | undefined };
  homeCounter += 1;
  const lifecycle = createCodexHostLifecycle({
    home: home ?? join(tmpdir(), `codex-lifecycle-home-${homeCounter}`),
    identify: async () => state.identity,
    turns,
    connect: async (mode, identity) => {
      calls.push({ mode, billing: identity.billing, home: identity.home });
      await state.gate?.promise;
      const client = new FakeClient();
      clients.push(client);
      return client;
    },
  });
  return { lifecycle, calls, clients, state, turns };
}

test('the first connection starts the daemon, overlapping ones reuse it, and a closed one frees the slot', async () => {
  const { lifecycle, calls, clients } = lifecycleFixture();
  const [first, second] = await Promise.all([lifecycle.connect(), lifecycle.connect()]);
  expect(calls.map((call) => call.mode)).toEqual(['start', 'reuse']);
  expect(lifecycle.liveConnections).toBe(2);
  await first.close();
  await second.close();
  await waitUntil(() => lifecycle.liveConnections === 0, { message: 'both clients to close' });
  await lifecycle.connect();
  expect(calls.map((call) => call.mode)).toEqual(['start', 'reuse', 'start']);
  await lifecycle.connect({ reattach: true });
  expect(calls.at(-1)?.mode).toBe('reattach');
  expect(clients).toHaveLength(4);
});

test('a child that exits by itself frees its slot', async () => {
  const { lifecycle, clients } = lifecycleFixture();
  await lifecycle.connect();
  clients[0]?.exit();
  await waitUntil(() => lifecycle.liveConnections === 0, { message: 'the exit to be seen' });
});

test('connections run one at a time, in call order', async () => {
  const { lifecycle, calls, state } = lifecycleFixture();
  state.gate = Promise.withResolvers<void>();
  const first = lifecycle.connect();
  const second = lifecycle.connect();
  await waitUntil(() => calls.length === 1, { message: 'the first connection to start' });
  // The second has not reached `connect` while the first is held.
  expect(calls).toHaveLength(1);
  state.gate.resolve();
  await Promise.all([first, second]);
  expect(calls.map((call) => call.mode)).toEqual(['start', 'reuse']);
});

test('a wrong release, no credential, or a changed account or billing mode spawns nothing', async () => {
  const { lifecycle, calls, state } = lifecycleFixture();
  const refusals: [
    CodexCatalogIdentity,
    Parameters<typeof lifecycle.connect>[0],
    CodexHostUnavailableError['reason'],
  ][] = [
    [{ ...ready, executableVersion: undefined }, {}, 'executable-missing'],
    [{ ...ready, executableVersion: '0.1.0' }, {}, 'version-mismatch'],
    [{ ...ready, billing: undefined }, {}, 'unavailable'],
    [{ ...ready, billing: 'api-key' }, { billedTo: 'plan-token' }, 'identity-changed'],
    [{ ...ready, account: 'account-beta' }, { account: 'account-alpha' }, 'identity-changed'],
  ];
  for (const [identity, request, reason] of refusals) {
    state.identity = identity;
    const error = await rejectionOf(lifecycle.connect(request));
    expect(error).toBeInstanceOf(CodexHostUnavailableError);
    expect((error as CodexHostUnavailableError).reason).toBe(reason);
  }
  expect(calls).toEqual([]);
  // Unknown account on either side is not a change: an environment credential has none.
  state.identity = { ...ready, account: undefined };
  await lifecycle.connect({ billedTo: 'plan-token' });
  expect(calls).toHaveLength(1);
});

test('the request is read when connect is called, not when it runs', async () => {
  const { lifecycle, calls, state } = lifecycleFixture();
  state.gate = Promise.withResolvers<void>();
  const holding = lifecycle.connect();
  await waitUntil(() => calls.length === 1, { message: 'the first connection to start' });
  const request = { billedTo: 'plan-token' as const };
  const queued = lifecycle.connect(request);
  (request as { billedTo: string }).billedTo = 'api-key';
  state.gate.resolve();
  await holding;
  // Had the request been read late, 'api-key' would not match the plan credential and this would reject.
  expect(await queued).toBeInstanceOf(FakeClient);
});

test('disconnect refuses new connections, closes every live client, then stops, and ends open turns once', async () => {
  const turns = createCodexActiveTurns();
  const { lifecycle, clients, calls } = lifecycleFixture(turns);
  const client = await lifecycle.connect();
  const never = Promise.withResolvers<unknown>();
  const tracked = turns.track({ id: 'turn-1', threadId: 'thread-1', result: never.promise });
  const order: string[] = [];
  const stopping = lifecycle.disconnect(async () => {
    order.push(`stop with ${clients[0]?.closes} close`);
    return 'stopped';
  });
  const refused = await rejectionOf(lifecycle.connect());
  expect((refused as CodexHostUnavailableError).reason).toBe('disconnecting');
  expect(await stopping).toBe('stopped');
  expect(order).toEqual(['stop with 1 close']);
  expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'disconnected' });
  expect(calls).toHaveLength(1);
  expect(client).toBe(clients[0]!);
  // The turn rejecting afterwards cannot settle it a second time.
  never.reject(new Error('closed'));
  expect(turns.active()).toEqual([]);
  // New work is accepted again once the disconnect is done.
  await lifecycle.connect();
  expect(calls).toHaveLength(2);
});

test('disconnect waits for a connection under way, and a failed stop still ends the turns and reopens', async () => {
  const turns = createCodexActiveTurns();
  const { lifecycle, calls, state, clients } = lifecycleFixture(turns);
  state.gate = Promise.withResolvers<void>();
  const connecting = lifecycle.connect();
  await waitUntil(() => calls.length === 1, { message: 'the connection to start' });
  const tracked = turns.track({
    id: 'turn-1',
    threadId: 'thread-1',
    result: new Promise(() => undefined),
  });
  // A connection still queued behind the one under way is refused: the disconnect stops new work.
  const queued = rejectionOf(lifecycle.connect());
  const failure = new Error('the daemon would not stop');
  const stopping = rejectionOf(
    lifecycle.disconnect(async () => {
      throw failure;
    }),
  );
  state.gate.resolve();
  await connecting;
  expect(await stopping).toBe(failure);
  expect(((await queued) as CodexHostUnavailableError).reason).toBe('disconnecting');
  expect(calls).toHaveLength(1);
  // The connection that was under way was closed by the disconnect, not left behind.
  expect(clients[0]?.closes).toBe(1);
  expect(await tracked.settled).toMatchObject({ kind: 'ended', reason: 'disconnected' });
  state.gate = undefined;
  await lifecycle.connect();
});

test('connections requested while a disconnect is pending are all refused, and none starts a client', async () => {
  const { lifecycle, calls } = lifecycleFixture();
  const stopping = lifecycle.disconnect(async () => undefined);
  const first = rejectionOf(lifecycle.connect());
  const second = rejectionOf(lifecycle.connect());
  expect(((await first) as CodexHostUnavailableError).reason).toBe('disconnecting');
  expect(((await second) as CodexHostUnavailableError).reason).toBe('disconnecting');
  await stopping;
  expect(calls).toHaveLength(0);
  expect(lifecycle.liveConnections).toBe(0);
});

function turnOf(threadId: string, id: string) {
  const result = Promise.withResolvers<unknown>();
  const turn: CodexTrackableTurn & { finish(value: unknown): void; lose(): void } = {
    id,
    threadId,
    result: result.promise,
    finish: result.resolve,
    lose: () => result.reject(new Error('the client closed')),
  };
  return turn;
}

test('a turn settles exactly once, however it ends', async () => {
  const turns = createCodexActiveTurns();
  const turn = turnOf('thread-1', 'turn-1');
  const tracked = turns.track(turn);
  turn.finish({ status: 'completed' });
  expect(await tracked.settled).toEqual({ kind: 'finished', result: { status: 'completed' } });
  turns.abandon();
  expect(await tracked.settled).toEqual({ kind: 'finished', result: { status: 'completed' } });
  expect(turns.active()).toEqual([]);
});

test('ending a tracked turn ends that turn alone, once, and frees the lifecycle to start again', async () => {
  const turns = createCodexActiveTurns();
  const { lifecycle } = lifecycleFixture(turns);
  const client = await lifecycle.connect();
  const mine = turnOf('thread-1', 'turn-1');
  const other = turnOf('thread-2', 'turn-2');
  const tracked = turns.track(mine);
  const bystander = turns.track(other);
  // The client goes away first, so the turn is lost and would block a start forever.
  await client.close();
  mine.lose();
  await waitUntil(() => lifecycle.liveConnections === 0, { message: 'the client to close' });
  tracked.end();
  tracked.end();
  expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'abandoned' });
  expect(turns.active()).toEqual([{ threadId: 'thread-2', turnId: 'turn-2' }]);
  other.finish('done');
  expect(await bystander.settled).toEqual({ kind: 'finished', result: 'done' });
  await lifecycle.connect();
  // A turn that finished is not reopened or overwritten by ending it.
  bystander.end();
  expect(await bystander.settled).toEqual({ kind: 'finished', result: 'done' });
});

test('a turn that lost its client stays open until recovered, and resumes on its own thread', async () => {
  const turns = createCodexActiveTurns();
  const first = turnOf('thread-1', 'turn-1');
  const other = turnOf('thread-2', 'turn-9');
  const tracked = turns.track(first);
  turns.track(other);
  first.lose();
  await waitUntil(() => turns.active('thread-1').length === 1, {
    message: 'the turn to be listed',
  });
  const asked: string[] = [];
  const resumed = turnOf('thread-1', 'turn-1');
  await turns.recover({
    resumeActiveTurn: async (threadId, turnId) => {
      asked.push(`${threadId}/${turnId}`);
      return threadId === 'thread-1' ? resumed : undefined;
    },
  });
  // The turn that never lost its client is not asked about.
  expect(asked).toEqual(['thread-1/turn-1']);
  resumed.finish('done');
  expect(await tracked.settled).toEqual({ kind: 'finished', result: 'done' });
  expect(turns.active()).toEqual([{ threadId: 'thread-2', turnId: 'turn-9' }]);
});

test('recovering one turn rejoins that turn alone and leaves every other lost turn open', async () => {
  const turns = createCodexActiveTurns();
  const mine = turnOf('thread-1', 'turn-1');
  const theirs = turnOf('thread-2', 'turn-2');
  const trackedMine = turns.track(mine);
  const trackedTheirs = turns.track(theirs);
  mine.lose();
  theirs.lose();
  await waitUntil(() => turns.active().length === 2, { message: 'both turns to be listed' });
  const asked: string[] = [];
  const resumedMine = turnOf('thread-1', 'turn-1');
  await turns.recover(
    {
      resumeActiveTurn: async (threadId, turnId) => {
        asked.push(`${threadId}/${turnId}`);
        return resumedMine;
      },
    },
    { threadId: 'thread-1', turnId: 'turn-1' },
  );
  expect(asked).toEqual(['thread-1/turn-1']);
  // The other turn was not asked about, was not ended, and can still be recovered by its owner.
  expect(turns.active('thread-2')).toEqual([{ threadId: 'thread-2', turnId: 'turn-2' }]);
  const resumedTheirs = turnOf('thread-2', 'turn-2');
  await turns.recover(
    { resumeActiveTurn: async () => resumedTheirs },
    { threadId: 'thread-2', turnId: 'turn-2' },
  );
  resumedMine.finish('mine');
  resumedTheirs.finish('theirs');
  expect(await trackedMine.settled).toEqual({ kind: 'finished', result: 'mine' });
  expect(await trackedTheirs.settled).toEqual({ kind: 'finished', result: 'theirs' });
  // A scope that names no lost turn asks nobody.
  await turns.recover(
    {
      resumeActiveTurn: async (threadId, turnId) => {
        asked.push(`${threadId}/${turnId}`);
        return undefined;
      },
    },
    { threadId: 'thread-9', turnId: 'turn-9' },
  );
  expect(asked).toEqual(['thread-1/turn-1']);
});

test('recovery hands back the tracked turn it rejoined, and only that one, so its new owner can end it', async () => {
  const turns = createCodexActiveTurns();
  const mine = turnOf('thread-1', 'turn-1');
  const gone = turnOf('thread-2', 'turn-2');
  const trackedMine = turns.track(mine);
  const trackedGone = turns.track(gone);
  mine.lose();
  gone.lose();
  await waitUntil(() => turns.active().length === 2, { message: 'both turns to be listed' });
  const rejoined = await turns.recover({
    resumeActiveTurn: async (threadId) =>
      threadId === 'thread-1' ? turnOf('thread-1', 'turn-1') : undefined,
  });
  // The turn the server no longer has ended as not resumable and is not handed back.
  expect(rejoined).toEqual([trackedMine]);
  expect(await trackedGone.settled).toMatchObject({ kind: 'ended', reason: 'not-resumable' });
  rejoined[0]?.end();
  expect(await trackedMine.settled).toEqual({ kind: 'ended', reason: 'abandoned' });
  expect(turns.active()).toEqual([]);
});

test('a turn the server no longer has, or one that answers as another thread, ends as not resumable', async () => {
  const turns = createCodexActiveTurns();
  const gone = turnOf('thread-1', 'turn-1');
  const misrouted = turnOf('thread-2', 'turn-2');
  const wrongTurn = turnOf('thread-3', 'turn-3');
  const failing = turnOf('thread-4', 'turn-4');
  const trackedAll = [gone, misrouted, wrongTurn, failing].map((turn) => turns.track(turn));
  for (const turn of [gone, misrouted, wrongTurn, failing]) turn.lose();
  await waitUntil(() => turns.active().length === 4, { message: 'the turns to be listed' });
  const failure = new Error('resume failed');
  await turns.recover({
    resumeActiveTurn: async (threadId) => {
      if (threadId === 'thread-2') return turnOf('thread-OTHER', 'turn-2');
      if (threadId === 'thread-3') return turnOf('thread-3', 'turn-OTHER');
      if (threadId === 'thread-4') throw failure;
      return undefined;
    },
  });
  const outcomes = await Promise.all(trackedAll.map((tracked) => tracked.settled));
  expect(
    outcomes.map((outcome) => (outcome.kind === 'ended' ? outcome.reason : outcome.kind)),
  ).toEqual(['not-resumable', 'not-resumable', 'not-resumable', 'not-resumable']);
  expect(outcomes[3]).toMatchObject({ cause: failure });
  expect(turns.active()).toEqual([]);
});

test('recovering twice resumes a lost turn once', async () => {
  const turns = createCodexActiveTurns();
  const turn = turnOf('thread-1', 'turn-1');
  turns.track(turn);
  turn.lose();
  await waitUntil(() => turns.active().length === 1, { message: 'the turn to be listed' });
  const hold = Promise.withResolvers<CodexTrackableTurn>();
  let asks = 0;
  const client = {
    resumeActiveTurn: async () => {
      asks += 1;
      return hold.promise;
    },
  };
  const first = turns.recover(client);
  const second = turns.recover(client);
  hold.resolve(turnOf('thread-1', 'turn-1'));
  await Promise.all([first, second]);
  expect(asks).toBe(1);
});

test('abandoning while a resume is under way ends the turn once and ignores the late resume', async () => {
  const turns = createCodexActiveTurns();
  const turn = turnOf('thread-1', 'turn-1');
  const tracked = turns.track(turn);
  turn.lose();
  await waitUntil(() => turns.active().length === 1, { message: 'the turn to be listed' });
  const hold = Promise.withResolvers<CodexTrackableTurn>();
  const recovering = turns.recover({ resumeActiveTurn: () => hold.promise });
  turns.abandon();
  expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'abandoned' });
  const resumed = turnOf('thread-1', 'turn-1');
  let followed = 0;
  const watched: CodexTrackableTurn = {
    id: resumed.id,
    threadId: resumed.threadId,
    get result() {
      followed += 1;
      return resumed.result;
    },
  };
  hold.resolve(watched);
  await recovering;
  // The ended turn is not followed again.
  expect(followed).toBe(0);
  resumed.finish('late');
  expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'abandoned' });
  expect(turns.active()).toEqual([]);
});

function approvalParams(threadId: unknown, marker: string): CommandExecutionRequestApprovalParams {
  return {
    threadId,
    turnId: `turn-${marker}`,
    itemId: `item-${marker}`,
    command: marker,
  } as unknown as CommandExecutionRequestApprovalParams;
}

test('an approval is held under the thread it names, and a request asked again shares one answer', async () => {
  const turns = createCodexActiveTurns();
  const answers: string[] = [];
  const decision = Promise.withResolvers<'accept'>();
  const handlers: CodexApprovalHandlers = {
    commandExecution: (params) => {
      answers.push(String(params.command));
      return decision.promise;
    },
  };
  const first = turns.approvals(handlers);
  const reattached = turns.approvals(handlers);
  // The same request id on two threads is two approvals; each stays with its own thread.
  const asked = [
    first.commandExecution?.(approvalParams('thread-1', 'one'), { requestId: 7 }),
    first.commandExecution?.(approvalParams('thread-2', 'two'), { requestId: 7 }),
  ];
  expect(turns.pendingApprovals('thread-1')).toEqual([{ threadId: 'thread-1', requestId: 7 }]);
  expect(turns.pendingApprovals('thread-2')).toEqual([{ threadId: 'thread-2', requestId: 7 }]);
  expect(turns.pendingApprovals('thread-3')).toEqual([]);
  // After a reattach the server asks thread 1's request again on the new connection.
  const again = reattached.commandExecution?.(approvalParams('thread-1', 'one'), { requestId: 7 });
  expect(answers).toEqual(['one', 'two']);
  decision.resolve('accept');
  expect(await Promise.all([...asked, again])).toEqual(['accept', 'accept', 'accept']);
  // The old connection's late confirmation cannot clear what the new connection now owns.
  first.resolved?.(7);
  expect(turns.pendingApprovals('thread-1')).toHaveLength(1);
  expect(turns.pendingApprovals('thread-2')).toEqual([]);
  reattached.resolved?.(7);
  expect(turns.pendingApprovals('thread-1')).toEqual([]);
});

test('a new child that reuses a request id for another command is asked again, never given the old answer', async () => {
  const turns = createCodexActiveTurns();
  const asked: string[] = [];
  const handlers: CodexApprovalHandlers = {
    commandExecution: (params) => {
      asked.push(String(params.command));
      return asked.length === 1 ? 'accept' : 'decline';
    },
  };
  const before = turns.approvals(handlers);
  const after = turns.approvals(handlers);
  // The same thread and request id, but another turn, another item, or another approval.
  const firstAnswer = await before.commandExecution?.(approvalParams('thread-1', 'rm-files'), {
    requestId: 1,
  });
  const otherTurn = await after.commandExecution?.(
    { ...approvalParams('thread-1', 'rm-files'), turnId: 'turn-other' },
    { requestId: 1 },
  );
  const otherItem = await after.commandExecution?.(
    { ...approvalParams('thread-1', 'rm-files'), itemId: 'item-other' },
    { requestId: 1 },
  );
  const otherApproval = await after.commandExecution?.(
    { ...approvalParams('thread-1', 'rm-files'), approvalId: 'approval-2' },
    { requestId: 1 },
  );
  expect([firstAnswer, otherTurn, otherItem, otherApproval]).toEqual([
    'accept',
    'decline',
    'decline',
    'decline',
  ]);
  expect(asked).toHaveLength(4);
});

test('an approval that names no thread is declined and never held; a handler that throws is not kept', async () => {
  const turns = createCodexActiveTurns();
  const failure = new Error('the handler failed');
  const wrapped = turns.approvals({
    fileChange: () => {
      throw failure;
    },
    commandExecution: () => 'accept',
  });
  for (const threadId of [undefined, '', 7]) {
    expect(await wrapped.commandExecution?.(approvalParams(threadId, 'x'), { requestId: 1 })).toBe(
      'decline',
    );
  }
  expect(
    await rejectionOf(
      Promise.resolve(wrapped.fileChange?.(approvalParams('thread-1', 'y'), { requestId: 2 })),
    ),
  ).toBe(failure);
  await waitUntil(() => turns.pendingApprovals('thread-1').length === 0, {
    message: 'the failed approval to be dropped',
  });
  expect(turns.approvals({}).commandExecution).toBeUndefined();
});

test('a turn that finishes releases only the approvals held for that thread and turn', async () => {
  const turns = createCodexActiveTurns();
  const wrapped = turns.approvals({ commandExecution: () => new Promise(() => undefined) });
  // approvalParams names turn `turn-<marker>`.
  void wrapped.commandExecution?.(approvalParams('thread-1', '1'), { requestId: 3 });
  void wrapped.commandExecution?.(approvalParams('thread-1', '2'), { requestId: 4 });
  void wrapped.commandExecution?.(approvalParams('thread-2', '1'), { requestId: 5 });
  const turn = turnOf('thread-1', 'turn-1');
  const tracked = turns.track(turn);
  expect(turns.pendingApprovals('thread-1')).toHaveLength(2);
  turn.finish('done');
  expect(await tracked.settled).toEqual({ kind: 'finished', result: 'done' });
  expect(turns.pendingApprovals('thread-1')).toEqual([{ threadId: 'thread-1', requestId: 4 }]);
  expect(turns.pendingApprovals('thread-2')).toEqual([{ threadId: 'thread-2', requestId: 5 }]);
});

test('an approval request missing its turn or item is declined and never held', async () => {
  const turns = createCodexActiveTurns();
  const asked: string[] = [];
  const wrapped = turns.approvals({
    commandExecution: () => {
      asked.push('asked');
      return 'accept';
    },
  });
  const whole = approvalParams('thread-1', 'x');
  for (const broken of [
    { ...whole, turnId: undefined },
    { ...whole, itemId: undefined },
    { ...whole, turnId: 4 },
    { ...whole, itemId: 4 },
  ]) {
    const answer = await wrapped.commandExecution?.(
      broken as unknown as CommandExecutionRequestApprovalParams,
      { requestId: 9 },
    );
    expect(answer).toBe('decline');
  }
  expect(asked).toEqual([]);
  expect(turns.pendingApprovals('thread-1')).toEqual([]);
});

test('rotating under a tracked turn never restarts the daemon: it is refused until the turn is recovered or abandoned', async () => {
  const turns = createCodexActiveTurns();
  const { lifecycle, calls, state } = lifecycleFixture(turns);
  const client = await lifecycle.connect();
  const turn = turnOf('thread-1', 'turn-1');
  const tracked = turns.track(turn);
  // The client goes away with the turn open, and the credential rotates.
  await client.close();
  turn.lose();
  await waitUntil(() => lifecycle.liveConnections === 0, { message: 'the client to close' });
  state.identity = { ...ready, revision: 'revision-two' };
  const refused = await rejectionOf(lifecycle.connect());
  expect((refused as CodexHostUnavailableError).reason).toBe('turns-active');
  expect(calls.map((call) => call.mode)).toEqual(['start']);
  // Reattaching is allowed, and so is starting once the turn is gone.
  await lifecycle.connect({ reattach: true });
  expect(calls.map((call) => call.mode)).toEqual(['start', 'reattach']);
  turns.abandon();
  expect(await tracked.settled).toEqual({ kind: 'ended', reason: 'abandoned' });
});

test('an uncreated home beneath a symlinked directory has one identity under every spelling', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-home-parent-'));
  const alias = `${root}-alias`;
  try {
    await symlink(root, alias);
    const first = lifecycleFixture(undefined, join(root, 'new-home', 'nested'));
    const refused = (() => {
      try {
        lifecycleFixture(undefined, join(alias, 'new-home', 'nested'));
      } catch (error) {
        return error;
      }
      throw new Error('Expected the second lifecycle to be refused.');
    })();
    expect((refused as CodexHostUnavailableError).reason).toBe('home-in-use');
    await first.lifecycle.connect();
    expect(first.calls[0]?.home).toBe(join(await realpath(root), 'new-home', 'nested'));
    first.lifecycle.dispose();
  } finally {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test('a second live lifecycle on the same home is refused until the first is disposed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-home-owner-'));
  try {
    const alias = `${root}-alias`;
    await symlink(root, alias);
    const first = lifecycleFixture(undefined, root);
    const refused = (() => {
      try {
        // A symlink to the same directory is the same home.
        lifecycleFixture(undefined, alias);
      } catch (error) {
        return error;
      }
      throw new Error('Expected the second lifecycle to be refused.');
    })();
    expect((refused as CodexHostUnavailableError).reason).toBe('home-in-use');
    first.lifecycle.dispose();
    const second = lifecycleFixture(undefined, alias);
    expect(await rejectionOf(first.lifecycle.connect())).toBeInstanceOf(CodexHostUnavailableError);
    // The connection sees the resolved home, not the alias.
    await second.lifecycle.connect();
    expect(second.calls[0]?.home).toBe(await realpath(root));
    second.lifecycle.dispose();
    await rm(alias);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
