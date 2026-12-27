/**
 * A Codex host over a temporary home, for the direct and delegated process tests (COR-3257). The
 * `codex` it finds is a shell script: it answers `--version` and the daemon commands, and runs the
 * fake App Server for a child. The daemon is that same fake, served on a socket in this process, so
 * a test can hold a request open with a promise of its own. The plan and the key are records the
 * test changes by hand, and the eligibility policy over them is the real one. No real Codex, account
 * or home is touched.
 */
import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import {
  chatgptEligibility,
  createCredentialEligibilityStore,
} from '@lostgradient/host-eligibility';
import { ProviderFailure, type ProviderFailureCode } from '@lostgradient/model-connections';
import {
  createChildRunRegistry,
  type ExternalTurnEvent,
  type ExternalTurnInput,
  type JSONValue,
} from '@lostgradient/operative';
import { Conversation } from 'conversationalist';
import { readdirSync, readFileSync, statSync, watch } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { FakeAppServer } from '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts';
import { chatgptFailureRecords } from './chatgpt-plan.ts';
import { createCodexHost, type CodexHostOptions } from './codex-host.ts';
import { processEnvironment } from './environment-configuration.ts';

const APP_SERVER = fileURLToPath(
  new URL(
    '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts',
    import.meta.url,
  ),
);

export const PLAN_ID = 'connection-plan';
export const KEY_ID = 'connection-key';
const PRINCIPAL = 'anonymous:local';
const DEPLOYMENT = 'deployment-1';
/** Stand in for bearer values. They must never appear in anything a run reports or saves. */
export const PLAN_TOKEN = 'sentinel-plan-token-7d1f';
export const API_KEY = 'sentinel-api-key-93ac';

/** Runs `body` against a new harness and closes it, whatever happened. */
export async function withHarness(
  options: CodexHarnessOptions,
  body: (harness: CodexHarness) => Promise<void>,
): Promise<void> {
  const harness = await createCodexHarness(options);
  try {
    await body(harness);
  } finally {
    await harness.close();
  }
}

let earlierScenario: Promise<unknown> = Promise.resolve();

/**
 * Starts a scenario as its file is loaded, after the scenarios before it, and returns the test that
 * reports how it ended. A scenario boots processes, so none of them runs on a test's own clock.
 */
export function scenario(
  options: CodexHarnessOptions,
  body: (harness: CodexHarness) => Promise<void>,
): () => Promise<void> {
  const ended = earlierScenario
    .then(() => withHarness(options, body))
    .then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
  earlierScenario = ended;
  return async () => {
    const failed = await ended;
    if (failed !== undefined) throw failed.error;
  };
}

/** The error a run ended with, or `undefined`. */
export function errorOf<Failure>(
  outcome: Promise<{ readonly error?: Failure }>,
): Promise<Failure | undefined> {
  return outcome.then((ended) => ended.error);
}

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function memoryStore() {
  const records = new Map<string, { value: unknown; revision: string }>();
  let writes = 0;
  return {
    records,
    async read(key: string) {
      return records.get(key);
    },
    async write(key: string, value: unknown, revision: string | undefined) {
      if (records.get(key)?.revision !== revision)
        return { ok: false as const, reason: 'conflict' as const };
      writes += 1;
      records.set(key, { value: structuredClone(value), revision: String(writes) });
      return { ok: true as const, revision: String(writes) };
    },
  };
}

export interface CodexHarnessOptions {
  /** Whether the ChatGPT plan is signed in at the start. */
  readonly plan?: boolean;
  /** Whether an API key is saved at the start. */
  readonly key?: boolean;
  /** Whether the home confirms one person's machine. */
  readonly personal?: boolean;
  /** Whether a daemon keeps a pending request for the next connection. */
  readonly reconnectable?: boolean;
  /** The release the installed script reports; `null` installs none. */
  readonly release?: string | null;
  /** A workspace with members: chats use the plan, and Codex is lent none of it. */
  readonly shared?: boolean;
}

export type CodexHarness = Awaited<ReturnType<typeof createCodexHarness>>;

async function createCodexHarness(harness: CodexHarnessOptions = {}) {
  // No Codex installed on this machine may be found, let alone started.
  const searchPath = processEnvironment()['PATH'];
  process.env['PATH'] = '/usr/bin:/bin';
  const home = await realpath(await mkdtemp(join(tmpdir(), 'cx-')));
  const workspace = join(home, 'work');
  const codexHome = join(home, 'codex', 'sessions');
  await mkdir(workspace, { recursive: true });
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const socket = join(codexHome, 's.sock');
  const logs = { daemon: join(home, 'daemon.log'), children: join(home, 'children.log') };
  const childMethods = join(home, 'methods.log');
  const gate = {
    armed: join(home, 'hold'),
    reached: join(home, 'reached'),
    release: join(home, 'release.fifo'),
  };
  const release = harness.release === undefined ? PINNED_CODEX_VERSION : harness.release;
  const executable = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin', 'codex');
  if (release !== null) {
    await mkdir(dirname(executable), { recursive: true });
    await writeFile(
      executable,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then',
        `  printf '%s\\n' 'codex-cli ${release}'`,
        '  exit 0',
        'fi',
        'if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then',
        `  echo "$3" >> ${shellLiteral(logs.daemon)}`,
        `  printf '%s\\n' ${shellLiteral(JSON.stringify({ socketPath: socket, appServerVersion: PINNED_CODEX_VERSION }))}`,
        '  exit 0',
        'fi',
        `echo "$$ \${ACCESS_TOKEN:-$OPENAI_API_KEY}" >> ${shellLiteral(logs.children)}`,
        // A test that armed the gate holds this child before it can answer anything.
        `if [ -f ${shellLiteral(gate.armed)} ]; then`,
        `  rm ${shellLiteral(gate.armed)}`,
        `  mkfifo ${shellLiteral(gate.release)}`,
        `  : > ${shellLiteral(gate.reached)}`,
        `  cat ${shellLiteral(gate.release)} > /dev/null`,
        'fi',
        `export FAKE_LOG_PATH=${shellLiteral(childMethods)}`,
        `exec ${shellLiteral(process.execPath)} ${shellLiteral(APP_SERVER)}`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
  }

  // The daemon.
  interface Peer {
    input: PassThrough;
    server?: FakeAppServer;
  }
  const received: string[] = [];
  const holds = new Map<string, Promise<void>>();
  const waiters: { method: string; count: number; resolve: () => void }[] = [];
  const sockets = new Set<Bun.ServerWebSocket<Peer>>();
  let connections = 0;
  const count = (method: string) => received.filter((entry) => entry === method).length;
  const onReceived = (method: string) => {
    received.push(method);
    // A copy: a resolved waiter leaves the list while it is walked.
    for (const waiter of waiters.slice()) {
      if (count(waiter.method) < waiter.count) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  let failureHold: (() => Promise<void>) | undefined;
  let active: Bun.ServerWebSocket<Peer> | undefined;
  function attach(peer: Peer, send: (line: string) => void) {
    const output = new PassThrough();
    peer.server = new FakeAppServer(peer.input, output, {
      home: codexHome,
      credential: 'daemon',
      reconnectable: harness.reconnectable ?? false,
      onReceived,
      before: (method) => holds.get(method),
      beforeFailure: () => failureHold?.(),
      onExit: () => {
        for (const connection of sockets) connection.close();
      },
    });
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().trimEnd().split('\n')) send(line);
    });
  }
  const shared: Peer | undefined = harness.reconnectable ? { input: new PassThrough() } : undefined;
  if (shared !== undefined) attach(shared, (line) => void active?.send(line));
  const daemon = Bun.serve<Peer>({
    unix: socket,
    fetch(request, server) {
      if (server.upgrade(request, { data: shared ?? { input: new PassThrough() } })) return;
      return new Response('Upgrade required', { status: 426 });
    },
    websocket: {
      open(connection) {
        connections += 1;
        sockets.add(connection);
        if (shared === undefined) attach(connection.data, (line) => void connection.send(line));
        else active = connection;
      },
      message(connection, message) {
        connection.data.input.write(`${String(message)}\n`);
      },
      close(connection) {
        sockets.delete(connection);
        if (shared === undefined) connection.data.input.end();
        if (active === connection) active = undefined;
      },
    },
  });

  // The plan and the key, as records the test changes.
  const store = memoryStore();
  const state = createCredentialEligibilityStore(store);
  const plan = {
    signedIn: harness.plan ?? true,
    unknown: false,
    revision: 0,
    accountId: 'account-1',
    label: 'label-1',
    token: PLAN_TOKEN,
    /** Held by a test to park a connection on its token. */
    hold: undefined as Promise<void> | undefined,
    asked: undefined as (() => void) | undefined,
    /** Holds one of the reads of who is signed in, which every authorization check makes. */
    identityHold: undefined as (() => Promise<void> | undefined) | undefined,
  };
  const key = { value: harness.key === true ? API_KEY : undefined, reads: 0 };
  const environment = harness.personal === false ? undefined : ('user-installation' as const);
  const planPolicy = chatgptEligibility(
    {
      environment,
      localCredentialStorage: true,
      principal: PRINCIPAL,
      workspace: DEPLOYMENT,
      deployment: DEPLOYMENT,
      state,
      ...chatgptFailureRecords('chats'),
    },
    {
      account: () => (plan.signedIn ? plan.accountId : undefined),
      revision: () => plan.revision,
      readCredential: async () => plan.token,
    },
    PLAN_ID,
  );
  if (plan.signedIn && environment !== undefined) await planPolicy.select(PLAN_ID);

  /** Whether the plan's own policy would run a ChatGPT chat now. */
  const chatsRun = () => planPolicy.decide(PLAN_ID, 'direct').then((decision) => decision.eligible);

  const childApprovals = {
    asked: [] as unknown[],
    closed: 0,
    answer: undefined as Promise<'approve' | 'deny'> | undefined,
    waiting: Promise.withResolvers<void>(),
    request(request: { signal?: AbortSignal }): Promise<'approve' | 'deny' | 'closed'> {
      childApprovals.asked.push(request);
      childApprovals.waiting.resolve();
      return new Promise((resolve) => {
        const close = () => {
          childApprovals.closed += 1;
          resolve('closed');
        };
        if (request.signal?.aborted === true) return close();
        request.signal?.addEventListener('abort', close, { once: true });
        void (childApprovals.answer ?? Promise.resolve('approve' as const)).then((answer) => {
          request.signal?.removeEventListener('abort', close);
          resolve(answer);
        });
      });
    },
  };
  const journal = new Map<string, unknown>();
  const journalHold = {
    write: undefined as Promise<void> | undefined,
    reached: Promise.withResolvers<void>(),
  };
  const peerCalls = {
    async read(at: { parentRunId: string; operationKey: string }) {
      return journal.get(JSON.stringify(at));
    },
    async write(at: { parentRunId: string; operationKey: string }, entry: unknown) {
      journalHold.reached.resolve();
      await journalHold.write;
      journal.set(JSON.stringify(at), entry);
    },
  };

  const hostOptions = {
    home,
    enabled: () => true,
    plan: {
      status: async () => {
        const base = { available: true, pending: false, models: [] as const };
        if (plan.unknown) return { ...base, signedIn: false, accountUnknown: true as const };
        if (!plan.signedIn || harness.shared === true) return { ...base, signedIn: false };
        const eligible = await chatsRun();
        return {
          ...base,
          signedIn: eligible,
          planUse: 'granted' as const,
          ...(eligible ? {} : { denied: 'selection' as const }),
        };
      },
      accessToken: async () => {
        plan.asked?.();
        await plan.hold;
        if (!plan.signedIn) throw new Error('Sign in with ChatGPT first.');
        return plan.token;
      },
      revision: () => plan.revision,
      lentIdentity: async () => {
        await plan.identityHold?.();
        return plan.signedIn && !plan.unknown
          ? { accountId: plan.accountId, label: plan.label }
          : undefined;
      },
    },
    readOpenAIKey: async () => {
      key.reads += 1;
      return key.value;
    },
    connections: {
      planId: PLAN_ID,
      keyId: KEY_ID,
      principal: PRINCIPAL,
      workspace: DEPLOYMENT,
      environment,
      localCredentialStorage: true,
      state,
    },
    bureau: () => ({ childApprovals, peerCalls }),
  } as unknown as CodexHostOptions;

  const hosts: ReturnType<typeof createCodexHost>[] = [];
  async function open() {
    const host = createCodexHost(hostOptions);
    hosts.push(host);
    await host.restoreModels();
    await host.modelChoices();
    return host;
  }
  let host = await open();

  function resolveAgent(from = host) {
    const resolved = from.resolveFileAgent({
      name: 'Notes',
      description: null,
      instructions: '',
      model: 'codex/gpt-5',
      codex: { workingDirectory: workspace },
      tools: [],
      card: [],
      a2a: false,
    });
    if (resolved === undefined || !('runner' in resolved))
      throw new Error(`The agent did not resolve: ${JSON.stringify(resolved)}`);
    return resolved.runner;
  }

  /** What a direct turn's review surface saw, and the answer it gives. */
  const reviews: unknown[] = [];
  const review = {
    answer: undefined as Promise<'approve' | 'deny'> | undefined,
    waiting: Promise.withResolvers<void>(),
  };
  const checkpoints: JSONValue[] = [];
  function turnInput(message: string, extra: Partial<ExternalTurnInput> = {}): ExternalTurnInput {
    return {
      runId: 'run',
      sessionId: 'session',
      message,
      history: new Conversation().current,
      state: undefined,
      approvals: {
        request: async (request) => {
          reviews.push(request);
          review.waiting.resolve();
          return review.answer ?? 'approve';
        },
      },
      claimInput: async () => [],
      checkpoint: async (value) => {
        if (value !== undefined) checkpoints.push(value);
      },
      signal: new AbortController().signal,
      ...extra,
    };
  }

  /** Drains a turn. It never rejects: how it ended is part of the outcome. */
  async function collect(turn: AsyncIterable<ExternalTurnEvent>) {
    const events: ExternalTurnEvent[] = [];
    try {
      for await (const event of turn) events.push(event);
    } catch (error) {
      return { events, error: error as Error & { reason?: string } };
    }
    return { events, error: undefined };
  }
  const send = (message: string, extra: Partial<ExternalTurnInput> = {}, from = host) =>
    collect(resolveAgent(from).runTurn(turnInput(message, extra)));

  /** What the delegated child announced. */
  const childEvents: Event[] = [];
  function delegate(
    task: string,
    context: { signal?: AbortSignal; durableOperationKey?: string } = {},
    from = host,
  ) {
    const registry = createChildRunRegistry();
    const emitter = new EventTarget();
    const dispatch = emitter.dispatchEvent.bind(emitter);
    emitter.dispatchEvent = (event) => {
      childEvents.push(event);
      return dispatch(event);
    };
    const setup = from.plugin.descriptor.setup?.({} as never) as unknown as {
      tools: { rawExecute(params: unknown, execution: unknown): Promise<unknown> }[];
    };
    const result = setup.tools[0]!.rawExecute(
      { task, directory: 'workspace' },
      {
        ...context,
        progress: () => undefined,
        executionContext: {
          childRegistry: registry,
          childEventEmitter: emitter,
          parentRunId: 'run-1',
        },
      },
    ).then(
      (value) => ({ value, error: undefined as (Error & { reason?: string }) | undefined }),
      (error: unknown) => ({ value: undefined, error: error as Error & { reason?: string } }),
    );
    return { result, registry };
  }

  const read = (file: string) => {
    try {
      return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };

  /** Every file the home holds, but the script's own logs: what a host saved. */
  function savedText(directory = join(home, 'codex')): string {
    let text = JSON.stringify([...store.records.values()]);
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (name === PINNED_CODEX_VERSION || path === socket) continue;
      const entry = statSync(path);
      if (entry.isDirectory()) text += savedText(path);
      else if (entry.isFile()) text += readFileSync(path, 'utf8');
    }
    return text;
  }

  return {
    home,
    workspace,
    plan,
    key,
    store,
    state,
    planPolicy,
    chatsRun,
    /** One ChatGPT chat, admitted now and failing when `fail` says, the way the plan records it. */
    async chatCall() {
      const bound = await planPolicy.bind(PLAN_ID, 'direct');
      if (!bound.ok) throw new Error(`The chat was refused: ${bound.reason}`);
      const outcome = Promise.withResolvers<ProviderFailureCode>();
      const started = Promise.withResolvers<void>();
      const done = bound.admission.dispatch(bound.connection, bound.request, async () => {
        started.resolve();
        throw new ProviderFailure(await outcome.promise);
      });
      await started.promise;
      return {
        async fail(code: ProviderFailureCode) {
          outcome.resolve(code);
          await done;
        },
      };
    },
    /** Holds the daemon's next rejected or failed turn open until `release`. */
    holdFailure() {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      failureHold = () => {
        failureHold = undefined;
        reached.resolve();
        return released.promise;
      };
      return { reached: reached.promise, release: () => released.resolve() };
    },
    reviews,
    review,
    checkpoints,
    childApprovals,
    childEvents,
    journalHold,
    get host() {
      return host;
    },
    open,
    resolveAgent,
    turnInput,
    collect,
    send,
    delegate,
    savedText,
    /** The daemon: what it received, how many clients connected, and a way to hold a request. */
    daemon: {
      received,
      count,
      get connections() {
        return connections;
      },
      get live() {
        return sockets.size;
      },
      hold(method: string, until: Promise<void>) {
        holds.set(method, until);
      },
      release(method: string) {
        holds.delete(method);
      },
      /** Resolves once the daemon has received `method` this many times. */
      reached(method: string, times = 1): Promise<void> {
        if (count(method) >= times) return Promise.resolve();
        const { promise, resolve } = Promise.withResolvers<void>();
        waiters.push({ method, count: times, resolve });
        return promise;
      },
      actions: () => read(logs.daemon),
    },
    /** The App Server children started so far, with the credential each was given. */
    children: () =>
      read(logs.children).map((line) => {
        const [pid, token] = line.split(' ');
        return { pid: Number(pid), token };
      }),
    childMethods: () => read(childMethods),
    /**
     * Holds the next child before it answers anything: `reached` resolves once it is waiting, and
     * `release` lets it go.
     */
    async holdChild() {
      const reached = Promise.withResolvers<void>();
      // The watcher is in place before the gate is armed, so no child can be missed.
      const watcher = watch(home, (_event, name) => {
        if (name === 'reached') reached.resolve();
      });
      await writeFile(gate.armed, '');
      return {
        reached: reached.promise,
        release: async () => {
          watcher.close();
          // The write waits for the child's reader, so the child is let go once it listens.
          await writeFile(gate.release, 'go');
          await rm(gate.release, { force: true });
          await rm(gate.reached, { force: true });
        },
      };
    },
    /** Removes the installed release, or replaces it with one that reports another version. */
    async replaceInstallation(version: string | undefined) {
      if (version === undefined) return rm(executable, { force: true });
      await writeFile(executable, `#!/bin/sh\necho codex-cli ${version}\n`, { mode: 0o700 });
    },
    /** A plan sign-in: a new revision and a new explicit selection, as the plan records them. */
    async signIn(accountId = plan.accountId) {
      plan.signedIn = true;
      plan.accountId = accountId;
      plan.revision += 1;
      plan.label = `label-${plan.revision + 1}`;
      await planPolicy.select(PLAN_ID);
    },
    /** A plan sign-out, through the host, as Settings does it. */
    signOut(from = host) {
      return from.disconnectPlan(async () => {
        plan.signedIn = false;
        plan.revision += 1;
        return undefined;
      });
    },
    /** The key is saved or removed, as the settings write it. */
    async saveKey(value: string | undefined) {
      key.value = value;
      await (host as { keyChanged?: () => Promise<void> }).keyChanged?.();
    },
    async restart() {
      await (host as { close?: () => Promise<void> }).close?.();
      host = await open();
      return host;
    },
    async close() {
      process.env['PATH'] = searchPath;
      for (const each of hosts) await (each as { close?: () => Promise<void> }).close?.();
      for (const { pid } of read(logs.children).map((line) => ({
        pid: Number(line.split(' ')[0]),
      }))) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // It has already exited.
        }
      }
      await daemon.stop(true);
      await rm(home, { recursive: true, force: true });
    },
  };
}
