/**
 * COR-3235: every call Weft's server takes that changes a run marks it first. A real engine behind
 * a real server, served as `startHost` serves it, over each transport.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  createLiveOperationRegistry,
  Engine,
  serve,
  workflow,
  type WorkflowContext,
} from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { afterEach, describe, expect, test } from 'bun:test';

import { createLocalAuthentication } from './engine-proxy.ts';
import { markingRelayedChanges } from './relayed-changes.ts';

const waiting = workflow({ name: 'waiting' }).execute(async function* (ctx: WorkflowContext) {
  return yield* ctx.waitForSignal<string>('go');
});

const KEY = 'relayed-changes-key';
const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function served(options: { shared?: boolean; mark?: (runId: string) => Promise<void> } = {}) {
  const engine = new Engine({ storage: new MemoryStorage() });
  engine.register(waiting);
  const marked: string[] = [];
  const server = serve({
    host: markingRelayedChanges({
      shared: options.shared ?? true,
      engine,
      mark:
        options.mark ??
        (async (runId) => {
          marked.push(runId);
        }),
      host: bunServerHost,
    }),
    engine,
    port: 0,
    hostname: '127.0.0.1',
    auth: createLocalAuthentication(KEY),
  });
  await server.ready;
  closers.push(
    () => engine[Symbol.dispose](),
    () => server.stop(),
  );

  const status = async (id: string) => {
    const state = await engine.get(id);
    return state?.status;
  };
  const running = async (id: string) => {
    await engine.start('waiting', null, { id });
    await waitUntil(async () => (await status(id)) === 'running');
    return id;
  };
  const post = async (path: string, body: unknown) => {
    const response = await fetch(new URL(path, server.url), {
      method: 'POST',
      headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  const call = async (method: string, params: object) => {
    const answered = await post('/jsonrpc', { jsonrpc: '2.0', id: 1, method, params });
    return JSON.parse(answered.text) as { result?: Record<string, unknown>; error?: unknown };
  };
  return { engine, server, marked, running, post, call, status };
}

/** Each operation that changes a run that exists, with a call of it on run `id`. */
const CHANGES: Record<string, (id: string) => object> = {
  'weft.workflows.signal': (id) => ({ workflowId: id, signalName: 'go' }),
  'weft.workflows.startorsignal': (id) => ({
    type: 'waiting',
    id,
    signalName: 'go',
    signalId: 'signal-1',
  }),
  'weft.workflows.update': (id) => ({ workflowId: id, updateName: 'rename', timeout: 0 }),
  'weft.workflows.attributes.set': (id) => ({ workflowId: id, attributes: {} }),
  'weft.activities.complete': (id) => ({ token: `async-act:v1:${id}:1:1`, result: null }),
  'weft.activities.fail': (id) => ({
    token: `async-act:v1:${id}:1:1`,
    error: { message: 'failed' },
  }),
  'weft.workflows.fork': (id) => ({ workflowId: id }),
  // Its own test below: it names runs by a filter.
  'weft.workflows.bulk.signal': () => ({}),
};

/**
 * The other operations that change something, and why none changes what a run that exists will do
 * with anyone's words.
 */
const NAMES_NOBODYS_WORDS: Record<string, string> = {
  'weft.workflows.start': 'a new run, which has no record',
  'weft.workflows.cancel': 'ends a run',
  'weft.workflows.timeout': 'ends a run',
  'weft.workflows.suspend': 'stops a run where it is',
  'weft.workflows.resume': 'carries on with what the run already holds',
  'weft.recover.all': 'carries on with what runs already hold',
  'weft.workflows.purge': 'removes runs',
  'weft.workflows.bulk.cancel': 'ends runs',
  'weft.workflows.bulk.delete': 'removes runs',
  'weft.workflows.bulk.retryfailed': 'runs again with what the run already holds',
  'weft.workflows.bulk.tags': 'labels, which no run reads back',
  'weft.workflows.tags.add': 'labels, which no run reads back',
  'weft.workflows.tags.remove': 'labels, which no run reads back',
  'weft.workflows.revisions.install': 'installs code, not a run',
  'weft.workflows.revisions.activate': 'changes which code later runs start with',
  'weft.workflows.revisions.preload': 'loads code',
  'weft.workflows.refresh': 'loads code',
  'weft.reviews.decision.submit': 'a review decision is not counted (COR-3422)',
  'weft.schedules.create': 'not a run: what a schedule starts is judged when it starts',
  'weft.schedules.update': 'not a run: an edit outside Bureau leaves a schedule with no editor',
  'weft.schedules.cancel': 'not a run',
  'weft.schedules.pause': 'not a run',
  'weft.schedules.resume': 'not a run',
  'weft.schedules.skipnext': 'not a run',
  'weft.schedules.unskip': 'not a run',
  'weft.schedules.runnow': 'a new run, which has no record',
  'weft.tasks.deadletters.retry': 'sends the same task again',
  'weft.tasks.diagnostics.deadletters.clear': 'removes diagnostics',
  'weft.workers.drain': 'workers, not runs',
  'weft.workers.resume': 'workers, not runs',
  'weft.workers.forget': 'workers, not runs',
  'weft.worker.deployments.drain': 'workers, not runs',
  'weft.worker.deployments.resume': 'workers, not runs',
  'weft.worker.deployments.setrouting': 'workers, not runs',
  'weft.worker.deployments.promote': 'workers, not runs',
  'weft.worker.deployments.rollback': 'workers, not runs',
  'weft.worker.deployments.remove': 'workers, not runs',
  // A documented limit: raw storage can change any record there is.
  'weft.storage.put': 'raw storage, outside what can be attributed to a run',
  'weft.storage.delete': 'raw storage, outside what can be attributed to a run',
  'weft.storage.batch': 'raw storage, outside what can be attributed to a run',
  'weft.storage.conditionalbatch': 'raw storage, outside what can be attributed to a run',
};

/** The operations that only read, but ask for a scope that does not say so. */
const ONLY_READS = [
  'weft.conformance.report',
  'weft.storage.capabilities',
  'weft.storage.get',
  'weft.storage.preview',
  'weft.storage.scan',
  'weft.tasks.deadletters.get',
  'weft.worker.deployments.preview',
  'weft.worker.startoverrides.preview',
  'weft.workflows.events',
  'weft.workflows.events.sse',
  // Says who the caller is, to any caller.
  'weft.system.principal',
];

/** Whether an operation asks for any more than to read. */
function changesSomething(access: unknown): boolean {
  const scopes = (access as { scopes?: { scopes?: string[] } }).scopes?.scopes;
  return scopes === undefined || !scopes.every((scope) => scope.endsWith(':read'));
}

describe('a call Weft’s server takes', () => {
  test('is classified: a new operation that changes something fails here', () => {
    const changing = createLiveOperationRegistry()
      .list()
      .filter((operation) => changesSomething(operation.access))
      .map((operation) => operation.name)
      .filter((name) => !ONLY_READS.includes(name));
    expect(changing.toSorted()).toEqual(
      [...Object.keys(CHANGES), ...Object.keys(NAMES_NOBODYS_WORDS)].toSorted(),
    );
  });

  test.each(Object.keys(CHANGES).filter((name) => name !== 'weft.workflows.bulk.signal'))(
    '%s marks the run it changes',
    async (method) => {
      const host = await served();
      const id = await host.running('run-1');
      const answered = await host.call(method, CHANGES[method]!(id));
      // A fork is a new run, marked under its own identifier.
      const expected = method === 'weft.workflows.fork' ? String(answered.result?.['id']) : id;
      expect(host.marked, JSON.stringify(answered)).toContain(expected);
    },
  );

  test('a bulk signal marks exactly the runs it reaches', async () => {
    const host = await served();
    await host.running('run-1');
    await host.running('run-2');
    const request = { status: 'running', name: 'go', requestId: 'bulk-1' };
    const preview = await host.call('weft.workflows.bulk.signal', { ...request, dryRun: true });
    expect(host.marked).toEqual([]);
    await host.call('weft.workflows.bulk.signal', {
      ...request,
      confirmationToken: preview.result?.['confirmationToken'],
    });
    expect(host.marked.toSorted(), JSON.stringify(preview)).toEqual(['run-1', 'run-2']);
  });

  test('marks over REST', async () => {
    const host = await served();
    await host.running('run-1');
    const answered = await host.post('/v1/workflows/run-1/signal/go', {});
    expect(host.marked, answered.text).toEqual(['run-1']);
  });

  test('marks over the WebSocket', async () => {
    const host = await served();
    await host.running('run-1');
    const url = new URL('/jsonrpc', host.server.url);
    url.protocol = 'ws:';
    // Bun's `WebSocket` takes headers, which the DOM's type of the second argument does not name.
    const Socket = WebSocket as new (url: URL, options: Bun.WebSocketOptions) => WebSocket;
    const socket = new Socket(url, { headers: { 'x-api-key': KEY } });
    closers.push(() => socket.close());
    const answer = new Promise<string>((resolve, reject) => {
      socket.addEventListener('message', (event) => resolve(String(event.data)));
      socket.addEventListener('error', () => reject(new Error('The socket failed.')));
      socket.addEventListener('open', () =>
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'weft.workflows.signal',
            params: { workflowId: 'run-1', signalName: 'go' },
          }),
        ),
      );
    });
    const text = await answer;
    expect(host.marked, text).toEqual(['run-1']);
  });

  test('does not deliver a change it could not mark', async () => {
    const host = await served({ mark: () => Promise.reject(new Error('storage is down')) });
    await host.running('run-1');
    const answered = await host.call('weft.workflows.signal', {
      workflowId: 'run-1',
      signalName: 'go',
    });
    expect(answered.error).toBeDefined();
    expect(await host.status('run-1')).toBe('running');
  });

  test('leaves alone what the host itself does with the engine', async () => {
    const host = await served();
    await host.running('run-1');
    await host.engine.signal('run-1', 'go', 'done');
    expect(host.marked).toEqual([]);
  });

  test('marks nothing in a home with one person', async () => {
    const host = await served({ shared: false });
    await host.running('run-1');
    const answered = await host.call('weft.workflows.signal', {
      workflowId: 'run-1',
      signalName: 'go',
    });
    expect(answered.error).toBeUndefined();
    expect(host.marked).toEqual([]);
  });
});
