/**
 * A paired home, a controller, a real engine and a counting fake provider for the tests of `run`,
 * over loopback. Importing this starts nothing and registers no test hooks.
 */
import { existsSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { dirname, join } from 'node:path';

import {
  SemanticEventV2Schema,
  type SemanticEventV2,
} from '@lostgradient/backchannel/semantic-events-v2';
import { createDefaultRuntimeServices, type RuntimeTimers } from '@lostgradient/lifecycle';
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { activity, Engine, serve, workflow, type WorkflowContext } from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { WEFT_CLAIM_HEADER } from '@lostgradient/worker-host/weft';
import { expect } from 'bun:test';

import { createProviderWorld } from './connection.test-support.ts';
import type { PairingStatusReport } from './pairing-commands.ts';
import { createPairingController, scopeId } from './pairing-controller.test-support.ts';
import {
  freshDirectory,
  invoke,
  personalMachine,
  removeFreshDirectories,
} from './worker.test-support.ts';

const entry = join(import.meta.dir, 'run-entry.test-support.ts');
/** The key the engine takes, marked so a leak shows. */
export const ENGINE_KEY = 'MARKER-engine-key-6c1d';
const API_KEY = 'sk-synthetic-KEY-ALPHA-0000000000';
/** The prompt `ask` sends. */
export const PROMPT = 'MARKER-prompt-text';
/** What the Activity takes: one step's messages. */
export const MESSAGES = { messages: [{ role: 'user', content: PROMPT }] };
/** The text of the provider's answer. */
export const ANSWER = 'MARKER-answer-text';
/** What the Activity returns for `answered`: the text, and the counts its provider stated. */
export const OUTPUT = {
  text: ANSWER,
  usage: { inputTokens: 11, outputTokens: 7, cachedInputTokens: 4 },
};
const responsesAddress = 'https://api.openai.com/v1/responses';

/** The providers a home can connect. */
export const providers = ['openai', 'chatgpt'] as const;
/** One provider a home can connect. */
export type Provider = (typeof providers)[number];
/** The model `run` is started with, by provider. */
export const modelOf = { openai: 'key-model', chatgpt: 'plan-model' } as const;
/** What each provider bills. */
export const billingOf = { openai: 'api-key', chatgpt: 'plan' } as const;

/** Undone after each scenario, last first, whether or not it passed. */
export const cleanups: (() => unknown)[] = [];

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
/** Runs `body`, then every cleanup and removes the fresh directories. Returns its outcome. */
export async function scenario(body: () => Promise<void>): Promise<unknown> {
  const outcome = await outcomeOf(body);
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  removeFreshDirectories();
  return outcome;
}

const usage = {
  input_tokens: 11,
  input_tokens_details: { cached_tokens: 4 },
  output_tokens: 7,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 18,
};

type Ending = { status?: string; reason?: string; refusal?: string };

/** One Responses answer, whole or as server-sent events, as the request asked. */
export function answered(body: { stream?: boolean }, ending: Ending = {}): Response {
  const status = ending.status ?? 'completed';
  const content =
    ending.refusal === undefined
      ? { type: 'output_text', text: ANSWER, annotations: [] }
      : { type: 'refusal', refusal: ending.refusal };
  const item = {
    type: 'message',
    id: 'msg_test',
    role: 'assistant',
    status: 'completed',
    content: [content],
  };
  const response = {
    id: 'resp_test',
    object: 'response',
    created_at: 1,
    model: 'synthetic',
    status,
    error: null,
    incomplete_details: ending.reason === undefined ? null : { reason: ending.reason },
    output: [item],
    usage,
  };
  if (body.stream !== true) return Response.json(response);
  const events = [
    { type: 'response.created', response: { ...response, output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: status === 'incomplete' ? 'response.incomplete' : 'response.completed', response },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

/** How the fake provider answers one request. */
export type Answer = (body: { stream?: boolean }) => Response | Promise<Response>;

/** The input of one `model` task. */
export type ModelInput = { model: string; tools: string[]; input: unknown };

/** A link to the engine that can go silent: both ends stay open and nothing more passes. */
export async function relayTo(address: string) {
  const { port } = new URL(address);
  let silent = false;
  let opened = 0;
  const pairs: [Socket, Socket][] = [];
  const server = createServer((near) => {
    opened += 1;
    const far = connect(Number(port), '127.0.0.1');
    pairs.push([near, far]);
    near.on('data', (data) => void (silent || far.write(data)));
    far.on('data', (data) => void (silent || near.write(data)));
    for (const end of [near, far]) end.on('error', () => undefined);
    near.on('close', () => void (silent || far.destroy()));
    far.on('close', () => near.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const loseEngine = () => {
    for (const [, far] of pairs) far.destroy();
  };
  cleanups.push(() => {
    loseEngine();
    server.close();
  });
  return {
    address: address.replace(`:${port}/`, `:${(server.address() as AddressInfo).port}/`),
    opened: () => opened,
    silence: () => {
      silent = true;
    },
    /** What the engine sees once it gives the silent link up. */
    loseEngine,
  };
}

/** A real engine and server whose Activities run on remote Workers only. */
export async function createEngine() {
  const engine = await Engine.create({
    recover: false,
    startScheduler: true,
    activityExecution: { mode: 'remote', visibilityTimeoutMilliseconds: 60_000 },
  });
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    auth: {
      apiKeys: [ENGINE_KEY],
      defaultApiKeyScopes: ['workers:write', 'system:read', 'workflows:read'],
    },
    visibilityPollIntervalMs: 20,
    workerReconnectGracePeriodMs: 100,
  });
  const claims = new Map<string, string>();
  engine.addInterceptor({
    *activity(interception, next) {
      const claim = claims.get(interception.workflowId);
      if (claim !== undefined) interception.headers.set(WEFT_CLAIM_HEADER, claim);
      return yield* next(interception);
    },
  });
  // On the wire an Activity is its workflow's type, a full stop and its own name.
  for (const [type, name] of [
    ['model', 'generate'],
    ['other', 'activity'],
  ] as const) {
    const remote = activity({
      name,
      execute: async (_input: unknown): Promise<unknown> => {
        throw new Error('A remote Activity never runs on the engine host.');
      },
    });
    engine.register(
      workflow({ name: type })
        .activities({ [name]: remote })
        .execute(async function* (context: WorkflowContext, input: unknown) {
          return yield* context.run(remote, input);
        }),
    );
  }
  cleanups.push(async () => {
    await server.stop();
    engine[Symbol.dispose]();
  });

  let started = 0;
  return {
    address: `ws://127.0.0.1:${new URL(server.url).port}/v1/tasks/default/stream`,
    workers: () => server.registry.getAll(),
    /** Starts one workflow and returns once its task is in the ledger. */
    async ask(type: 'model' | 'other', input: unknown, claim: unknown) {
      started += 1;
      const workflowId = `question-${started}`;
      claims.set(workflowId, JSON.stringify(claim));
      const handle = await engine.start(type, input, { id: workflowId });
      const operationId = `async-act:v1:${workflowId}:0:1`;
      await waitUntil(
        async () =>
          (await engine.storage.get(`task-ledger:${encodeURIComponent(operationId)}`)) !== null,
        { message: `the task of ${workflowId}` },
      );
      // A rejection is read by whoever asks for the result, so it is never an unhandled one.
      const result: Promise<unknown> = handle.result();
      result.catch(() => undefined);
      return { operationId, result };
    },
    async state(operationId: string): Promise<string> {
      const response = await fetch(
        `${server.url}/api/v1/tasks/detail/${encodeURIComponent(operationId)}`,
        { headers: { Authorization: `Bearer ${ENGINE_KEY}` } },
      );
      return ((await response.json()) as { state: string }).state;
    },
  };
}

/** The facts a controller reads from what `run` printed, as COR-3273 will. */
export function claimOf(output: string) {
  const fact = (label: string) => new RegExp(`^${label}: (.+)$`, 'm').exec(output)![1]!;
  const [scope, id] = fact('Connection').split('/');
  return {
    version: 1,
    principal: fact('Owner'),
    scope: fact('Scope'),
    installationId: fact('Installation'),
    expectedGeneration: Number(fact('Generation')),
    connection: { reference: { scope, id }, revision: Number(fact('Revision')) },
    billingIntent: fact('Billing'),
  };
}

/** How a command ended and what it printed. */
export type Finished = { code: number; output: string; errors: string };

/**
 * One controller, one provider, one engine and one installation, with all that was ever printed.
 * `program` is the entry the installation's commands start, and `clock` is the controller's.
 */
export async function createWorld({
  program = entry,
  clock,
}: { program?: string; clock?: () => number } = {}) {
  const controller = createPairingController(clock);
  const world = await createProviderWorld();
  const requests: { credential: string; body: { model: string; stream?: boolean } }[] = [];
  const state = {
    answer: answered as Answer,
    /** Takes over the controller's answers. */
    controller: undefined as ((request: Request) => Response | Promise<Response>) | undefined,
    /** Takes over the answer to a renewal the issuer has made. */
    renewed: undefined as (() => Response) | undefined,
  };
  const outside = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/browser') {
        void world.openPage(await request.text());
        return new Response('');
      }
      if (pathname !== '/proxy') return (state.controller ?? controller.handle)(request);
      const headers = new Headers(request.headers);
      const target = headers.get('x-target')!;
      headers.delete('x-target');
      const text = await request.text();
      if (target !== responsesAddress) {
        const answer = await world.fetch(target, { method: request.method, headers, body: text });
        const renews = new URLSearchParams(text).get('grant_type') === 'refresh_token';
        return (renews ? state.renewed?.() : undefined) ?? answer;
      }
      const body = JSON.parse(text) as { model: string; stream?: boolean };
      requests.push({
        credential: headers.get('authorization')?.replace('Bearer ', '') ?? '',
        body,
      });
      return state.answer(body);
    },
  });
  cleanups.push(() => outside.stop(true));
  const address = `http://127.0.0.1:${outside.port}`;
  controller.identity.origin = address;
  const engine = await createEngine();
  const root = freshDirectory('worker-start');
  const home = join(root, 'home');
  const printed: string[] = [];
  const environment: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: freshDirectory('worker-start-user'),
    TMPDIR: root,
  };

  function start(
    argumentList: readonly string[],
    options: { input?: string | ReadableStream; keyFile?: string; home?: string } = {},
  ) {
    const at = options.home ?? home;
    const command = [process.execPath, program, address, ...argumentList, '--home', at];
    const child = spawnWithHangGuard(
      options.keyFile === undefined
        ? command
        : ['/bin/sh', '-c', `exec "$0" "$@" 3< '${options.keyFile}'`, ...command],
      {
        cwd: root,
        env: environment,
        stdin:
          options.input === undefined
            ? 'ignore'
            : typeof options.input === 'string'
              ? new Blob([options.input])
              : options.input,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await child.exited;
    });
    const seen = { output: '', errors: '' };
    async function read(stream: ReadableStream<Uint8Array>, into: 'output' | 'errors') {
      const decoder = new TextDecoder();
      for await (const chunk of stream) seen[into] += decoder.decode(chunk, { stream: true });
    }
    const finished: Promise<Finished> = Promise.all([
      child.exited,
      read(child.stdout, 'output'),
      read(child.stderr, 'errors'),
    ]).then(([code]) => {
      printed.push(seen.output, seen.errors);
      return { code, ...seen };
    });
    /** Waits for `text`, or for the command to end, which then fails on what it printed. */
    async function shows(text: string, where: 'output' | 'errors' = 'output', times = 1) {
      const shown = () => seen[where].split(text).length - 1 >= times;
      await waitUntil(() => shown() || child.exitCode !== null, { message: text });
      if (!shown()) expect(seen).toMatchObject({ [where]: expect.stringContaining(text) });
    }
    return { child, seen, finished, shows };
  }
  const command = (argumentList: readonly string[], input?: string) =>
    start(argumentList, input === undefined ? {} : { input }).finished;

  const runArguments = (provider: Provider, engineAddress = engine.address) => [
    'run',
    '--engine',
    engineAddress,
    '--provider',
    provider,
    '--model',
    modelOf[provider],
  ];
  const run = (
    provider: Provider,
    options: { key?: string; engine?: string; home?: string } = {},
  ) =>
    start([...runArguments(provider, options.engine), '--key-stdin'], {
      input: `${options.key ?? ENGINE_KEY}\n`,
      ...(options.home === undefined ? {} : { home: options.home }),
    });
  /** `run`, once it takes work. */
  async function ready(provider: Provider) {
    const worker = run(provider);
    await worker.shows('Ready.\n');
    return worker;
  }

  const connect = (provider: Provider) =>
    command(
      ['connect', '--provider', provider, ...(provider === 'openai' ? ['--key-stdin'] : [])],
      provider === 'openai' ? `${API_KEY}\n` : undefined,
    );

  async function pairing() {
    const result = await command(['pairing', 'status', '--json']);
    return JSON.parse(result.output) as PairingStatusReport;
  }

  async function pair() {
    const paired = await command(
      ['pair', '--origin', address, '--scope', scopeId, '--code-stdin', '--yes'],
      `${controller.issue('pair')}\n`,
    );
    expect(paired).toMatchObject({ code: 0 });
  }

  const receiptsPath = join(home, 'receipts.jsonl');
  function receipts(): SemanticEventV2[] {
    if (!existsSync(receiptsPath)) return [];
    return readFileSync(receiptsPath, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => SemanticEventV2Schema.parse(JSON.parse(line)));
  }

  /** Where each of these texts can be read, outside the credential stores. */
  function placesOf(texts: readonly string[]): string[] {
    const files = ['receipts.jsonl', 'live.json', 'enrollment.sqlite', 'enrollment.sqlite-wal']
      .map((name) => join(home, name))
      .filter((path) => existsSync(path));
    const places: [string, string][] = [
      ['printed', printed.join('\n')],
      ...files.map((path): [string, string] => [path, readFileSync(path, 'latin1')]),
    ];
    return places.flatMap(([where, content]) =>
      texts.filter((text) => content.includes(text)).map(() => where),
    );
  }
  const leaked = () =>
    placesOf([ENGINE_KEY, API_KEY, PROMPT, ANSWER, ...world.issuer.issuedTokens]);

  expect(await command(['init'])).toMatchObject({ code: 0 });
  return {
    program,
    controller,
    world,
    requests,
    state,
    engine,
    home,
    root,
    address,
    environment,
    start,
    command,
    runArguments,
    run,
    ready,
    connect,
    pair,
    pairing,
    claimOf,
    receiptsPath,
    receipts,
    placesOf,
    leaked,
    locked: () => existsSync(join(home, 'instance.lock')),
    ask(provider: Provider, claim: unknown, changes: Partial<ModelInput> = {}) {
      return engine.ask(
        'model',
        { model: modelOf[provider], tools: [], input: MESSAGES, ...changes },
        claim,
      );
    },
  };
}

/** What `createWorld` returns. */
export type World = Awaited<ReturnType<typeof createWorld>>;

/** A world that is paired and has connected each of `connected`. */
export async function readyWorld(...connected: Provider[]) {
  return prepared(await createWorld(), ...connected);
}

/** Pairs `world` and connects each of `connected`. */
export async function prepared(world: World, ...connected: Provider[]): Promise<World> {
  await world.pair();
  for (const provider of connected)
    expect(await world.connect(provider)).toMatchObject({ code: 0 });
  return world;
}

/** A `run` process. */
export type Worker = ReturnType<World['run']>;

/** Signals `worker` and waits for it to end. */
export async function stop(worker: Worker, signal: NodeJS.Signals = 'SIGTERM'): Promise<Finished> {
  worker.child.kill(signal);
  return worker.finished;
}

/** `run` inside this process, on signals and timers the test drives. */
export function runHere(
  world: World,
  options: {
    onKeyRead?: () => void;
    /** Takes the drain deadline as already reached. */
    impatient?: boolean;
    engine?: string;
    /** The clock this installation reads. */
    now?: () => number;
    /** Sends a heartbeat at once rather than ten seconds after the last. */
    brisk?: boolean;
  } = {},
) {
  let listener: (() => void) | undefined;
  let signalled = false;
  /** Every look at the host's state, once the test holds them. */
  let looks: (() => void)[] | undefined;
  const real = createDefaultRuntimeServices().timers;
  const timers: RuntimeTimers = {
    ...real,
    setTimeout(callback, milliseconds) {
      const early = options.impatient === true && signalled && milliseconds === 30_000;
      const beat = options.brisk === true && milliseconds === 10_000;
      return real.setTimeout(
        () => {
          if (looks !== undefined && milliseconds === 250) looks.push(callback);
          else callback();
        },
        early ? 0 : beat ? 100 : milliseconds,
      );
    },
  };
  const seen = { output: '' };
  const argumentList = [...world.runArguments('openai', options.engine), '--key-stdin'];
  const finished = invoke([...argumentList, '--home', world.home], {
    foreground: {
      signalSource: {
        on: (_name, next) => {
          listener = next;
        },
      },
      timers,
    },
    ...(options.now === undefined ? {} : { pairing: { now: options.now } }),
    transport: (request) => fetch(request),
    input: {
      isTerminal: false,
      readTerminal: () => Promise.reject(new Error('The key comes from standard input.')),
      readProtected: () => Promise.resolve(`${ENGINE_KEY}\n`),
      end: () => options.onKeyRead?.(),
    },
    connections: {
      fetch: (input, init) =>
        fetch(`${world.address}/proxy`, {
          ...init,
          headers: { ...Object.fromEntries(new Headers(init?.headers)), 'x-target': input },
        }),
      openPage: () => Promise.reject(new Error('No browser should open.')),
      probes: personalMachine,
    },
    writeOutput: (text) => {
      seen.output += text;
    },
  });
  return {
    finished,
    seen,
    ready: () => waitUntil(() => /^Ready\./m.test(seen.output), { message: 'readiness' }),
    signal(): void {
      signalled = true;
      listener!();
    },
    holdLooks(): void {
      looks = [];
    },
    releaseLooks(): void {
      const held = looks!;
      looks = undefined;
      for (const look of held) look();
    },
  };
}
