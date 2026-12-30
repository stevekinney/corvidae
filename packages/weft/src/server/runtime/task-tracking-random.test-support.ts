/**
 * Random orders of everything that can happen to one task on two servers that share a store
 * (COR-3676). After each order, the task must be finished, or offered within one sweep, and a server
 * must track nothing for a task that is over. A failure names its seed, which gives the same order.
 */
import { MemoryStorage } from '@lostgradient/storage';
import type { RemoteTaskRecord } from '../../core/task-ledger/task-ledger.ts';
import { drainLongPollQueue } from './long-poll-drain.ts';
import { cancelTask } from './task-dispatch.ts';
import { currentTaskHold } from './task-holds.ts';
import { handleTaskHeartbeatRequest, markTaskClaimedByLongPollWorker } from './task-polling.ts';
import { reconcileOrphanedRecords, scanExpiredTasks } from './task-reconciliation.ts';
import { handleTaskResultRequest } from './task-result-submission.ts';
import { disposeServers, holdBack, queued, Server, TASK } from './task-tracking.test-support.ts';
import { handleWorkerWebSocketMessage } from './websocket-worker.ts';
import { runWorkerDisconnectRequeue } from './worker-disconnect-requeue.ts';

const LEASE_AND_GRACE = 31_000;
const EVENTS = 14;

/** An attempt that a Worker was given, and the server and transport it came from. */
type Given = {
  server: number;
  workerId: string;
  attemptToken: string;
  input: unknown;
  workflowExecutionToken?: string;
  socket: boolean;
};

/** A small seeded generator: the same seed gives the same order. */
function seeded(seed: number): (below: number) => number {
  let state = seed + 0x6d2b79f5;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % below;
  };
}

// load-proof: all work here is in this process, on in-memory storage, and settle() also waits for every
// call and timer, so a turn only varies the order and nothing outside the event loop can be late
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Storage whose every call waits a random number of microtasks before and after. */
class UnevenStorage extends MemoryStorage {
  constructor(readonly random: (below: number) => number) {
    super();
  }

  async #apart<T>(call: () => Promise<T>): Promise<T> {
    if (this.random(12) === 0) await nextTurn();
    await holdBack(this.random(8));
    const value = await call();
    if (this.random(12) === 0) await nextTurn();
    await holdBack(this.random(8));
    return value;
  }

  override get(key: string) {
    return this.#apart(() => super.get(key));
  }

  override conditionalBatch(...batch: Parameters<MemoryStorage['conditionalBatch']>) {
    return this.#apart(() => super.conditionalBatch(...batch));
  }
}

class World {
  readonly random: (below: number) => number;
  readonly log: string[] = [];
  readonly given: Given[] = [];
  readonly servers: Server[];
  readonly #working: Array<Promise<unknown>> = [];
  readonly #storage: UnevenStorage;
  run = 0;
  workers = 0;
  clock = Date.now();

  constructor(readonly seed: number) {
    this.random = seeded(seed);
    this.#storage = new UnevenStorage(this.random);
    this.servers = [new Server('polling', this.#storage), new Server('polling', this.#storage)];
    for (const index of this.servers.keys()) if (this.random(2) === 0) this.connect(index);
  }

  fail(why: string): never {
    throw new Error(`seed ${this.seed}: ${why}\n${this.log.join('\n')}`);
  }

  socketWorker(index: number): string | undefined {
    return [...this.servers[index]!.context.workerSockets.keys()][0];
  }

  connect(index: number): void {
    if (this.socketWorker(index) !== undefined) return;
    const workerId = `worker-${++this.workers}`;
    const server = this.servers[index]!;
    server.connectWorker(workerId);
    const send = (text: string) => {
      const message = JSON.parse(text);
      if (message.type === 'task') this.take({ ...message, server: index, workerId, socket: true });
    };
    server.context.workerSockets.set(workerId, { send } as never);
    // As its registration does.
    void this.work(drainLongPollQueue(server.context, server.options, 'default'));
  }

  take(attempt: Given): void {
    this.log.push(
      `  server ${attempt.server} gave ${attempt.attemptToken}: ${String(attempt.input)}`,
    );
    if (attempt.input !== attempt.workflowExecutionToken) this.fail('the input is another run’s');
    this.given.push(attempt);
  }

  async start(index: number): Promise<void> {
    const old = this.run++;
    const server = this.servers[index]!;
    if (old > 0) void this.cancel(index, `run-${old}`);
    await holdBack(this.random(30));
    const name = `run-${old + 1}`;
    await server.store({ ...queued('new'), input: name, workflowExecutionToken: name });
    await server.offer();
  }

  cancel(index: number, workflowExecutionToken = `run-${this.run}`): Promise<unknown> {
    const { context, options } = this.servers[index]!;
    return this.work(
      cancelTask(context, options, TASK, 'random', { workflowExecutionToken }).catch(() => false),
    );
  }

  async poll(index: number): Promise<void> {
    const { context, options } = this.servers[index]!;
    const hint = await this.servers[index]!.pollHint();
    if (hint === null) return;
    const claim = await markTaskClaimedByLongPollWorker(context, options, hint);
    if (claim === null || typeof claim === 'string') return;
    const { input, workflowExecutionToken } = hint;
    const { workerId, attemptToken } = claim;
    this.take({
      server: index,
      workerId,
      attemptToken,
      input,
      ...(workflowExecutionToken !== undefined && { workflowExecutionToken }),
      socket: false,
    });
  }

  async answer({ server: index, workerId, attemptToken, socket }: Given): Promise<void> {
    const { context, options, request } = this.servers[index]!;
    const body = { workerId, attemptToken, status: 'completed', value: 1 };
    if (!socket) {
      await handleTaskResultRequest(context, options, ...request('result', body));
      return;
    }
    const ws = context.workerSockets.get(workerId);
    if (ws === undefined) return;
    const data = { pathname: '/v1/tasks/default/stream', workerId, workerRegistered: true };
    const connection = { data: { ...data, queue: 'default' }, send() {}, readyState: 1 };
    const message = JSON.stringify({ type: 'taskResult', operationId: TASK, ...body });
    handleWorkerWebSocketMessage(context, options, connection as never, message, () => {});
  }

  async heartbeat({ server: index, workerId, attemptToken }: Given): Promise<void> {
    const { context, options, request } = this.servers[index]!;
    const beat = request('heartbeat', { workerId, attemptToken });
    await handleTaskHeartbeatRequest(context, options, ...beat);
  }

  async disconnect(index: number): Promise<void> {
    const workerId = this.socketWorker(index);
    if (workerId === undefined) return;
    const { context, options } = this.servers[index]!;
    await runWorkerDisconnectRequeue(context, options, workerId, () => {});
  }

  async sweep(index: number): Promise<void> {
    const { context, options } = this.servers[index]!;
    await scanExpiredTasks(context, options, () => {});
    await reconcileOrphanedRecords(context, options, () => {});
  }

  work<T>(work: Promise<T>): Promise<T> {
    this.#working.push(work);
    return work;
  }

  /** Begin one random event without waiting for it. */
  begin(): void {
    const index = this.random(2);
    const attempt = this.given[this.random(Math.max(1, this.given.length))];
    const events: Array<[string, () => Promise<unknown> | void]> = [
      ['start', () => this.start(index)],
      ['cancel', () => this.cancel(index)],
      ['poll', () => this.poll(index)],
      ['poll', () => this.poll(index)],
      ['answer', () => attempt && this.answer(attempt)],
      ['heartbeat', () => attempt && this.heartbeat(attempt)],
      ['sweep', () => this.sweep(index)],
      ['expire', () => void (this.clock += LEASE_AND_GRACE)],
      ['disconnect', () => this.disconnect(index)],
      ['connect', () => this.connect(index)],
    ];
    const [name, event] = events[this.random(events.length)]!;
    this.log.push(`${name} on ${index}`);
    void this.work(Promise.resolve(event()));
  }

  /** Wait until nothing is under way: every call has ended, and no timer is left. */
  async settle(): Promise<void> {
    for (let quiet = 0; quiet < 12;) {
      await Promise.all(this.#working.splice(0));
      await nextTurn();
      const busy = this.servers.some(({ context }) => context.pendingTimers.size > 0);
      quiet = busy || this.#working.length > 0 ? 0 : quiet + 1;
    }
  }

  async sweepAll(): Promise<RemoteTaskRecord> {
    for (const index of this.servers.keys()) {
      await this.sweep(index);
      await this.settle();
    }
    const record = await this.servers[0]!.stored();
    if (record === null) this.fail('the task is gone');
    this.check(record);
    return record;
  }

  /** What must hold for a task in any state, once every server has swept. */
  check(record: RemoteTaskRecord): void {
    const isLive = 'attemptToken' in record && record.state !== 'terminal';
    let offered = false;
    for (const [index, server] of this.servers.entries()) {
      const { context } = server;
      const tracked = server.tracked();
      const state = `server ${index} tracks ${JSON.stringify(tracked)} for ${JSON.stringify(record)}`;
      const slots = context.registry.getAll().reduce((sum, worker) => sum + worker.inFlight, 0);
      if (slots > (tracked.attempt === undefined ? 0 : 1))
        this.fail(`a slot is left over: ${state}`);
      if (tracked.attempt !== undefined && !(isLive && record.attemptToken === tracked.attempt)) {
        this.fail(`a slot has another attempt: ${state}`);
      }
      const isTracked = Object.values(tracked).some((part) => part !== undefined && part !== false);
      if (record.state === 'terminal' && isTracked) this.fail(`something is left over: ${state}`);
      if (tracked.queue && currentTaskHold(context, TASK) === undefined) {
        this.fail(`a hint has no hold: ${state}`);
      }
      const isWaiting = context.taskQueue.pendingCount('default') > 0;
      if (record.state === 'queued') {
        if (tracked.run !== record.workflowExecutionToken) this.fail(`not offered: ${state}`);
        if (isWaiting && this.socketWorker(index) !== undefined) {
          this.fail(`an idle Worker is not given the task: ${state}`);
        }
      }
      offered ||= isWaiting;
    }
    if (record.state === 'queued' && !offered) this.fail('the task is not offered');
  }

  /** Bring the task to its end, as Workers that stay connected would. */
  async finish(): Promise<void> {
    for (let round = 0; round < 12; round++) {
      const record = await this.sweepAll();
      this.log.push(`finishing: ${record.state}`);
      if (record.state === 'terminal') return this.checkResult(record);
      if (record.state === 'queued') {
        const index = this.servers.findIndex(
          ({ context }) => context.taskQueue.pendingCount('default') > 0,
        );
        await this.poll(index);
        await this.settle();
        continue;
      }
      const holder = this.given.find((given) => {
        return 'attemptToken' in record && given.attemptToken === record.attemptToken;
      });
      if (
        record.state === 'leased' &&
        holder !== undefined &&
        (round > 5 || this.random(2) === 0)
      ) {
        await this.answer(holder);
        await this.settle();
        const answered = await this.servers[0]!.stored();
        if (answered?.state !== 'leased') continue;
        // Its Worker has left, so only the lease can end this attempt.
      }
      this.clock += LEASE_AND_GRACE;
    }
    this.fail('the task never ends');
  }

  /** The run that has the result is the one whose input its Worker got. */
  checkResult(record: Extract<RemoteTaskRecord, { state: 'terminal' }>): void {
    if (record.disposition !== 'resolved') return;
    const answered = this.given.find(({ attemptToken }) => attemptToken === record.attemptToken);
    if (answered?.input !== record.input) this.fail('the result is for the input of another run');
  }
}

/** Play one random order, check what is left, and return how the task ended. */
export async function playRandomOrder(seed: number): Promise<string> {
  const now = Date.now;
  const world = new World(seed);
  Date.now = () => world.clock;
  try {
    await world.start(world.random(2));
    for (let event = 0; event < EVENTS; event++) {
      world.begin();
      if (world.random(4) === 0) await nextTurn();
      await holdBack(world.random(30));
    }
    await world.settle();
    await world.finish();
    return world.log.join('\n');
  } finally {
    Date.now = now;
    disposeServers();
  }
}
