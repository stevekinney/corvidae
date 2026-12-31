/**
 * One home that has used Codex, for the tests of where Codex runs (COR-3660). It is set up with
 * Codex available, then started for one person or with members, in hosted mode or not. The `codex` it finds is a shell script that writes down every command, and its daemon is the
 * fake App Server on a socket in this process, which writes down every method. `HOME` is an empty
 * folder and `PATH` holds no Codex, so no real program, account or home is touched, and every key is
 * made up.
 */
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES } from '@lostgradient/bureau';
import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import type { GenerateContext } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { FakeAppServer } from '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts';
import * as codexHost from './codex-host.ts';
import { processEnvironment } from './environment-configuration.ts';
import { startHost, type Host, type HostOptions } from './host.ts';
import {
  actorsFile,
  claims,
  hostedAuthentication,
  hostedMembers,
  hostedVariables,
  IDENTITIES,
  keyServer,
  NOW,
  PUBLIC_ORIGIN,
  signingKey,
  signToken,
} from './hosted-access.test-support.ts';
import { createOffsetRuntime } from './offset-runtime.ts';
import {
  createBrowserSignIn,
  SHARED_ORIGIN,
} from './server-integration/browser-sign-in.test-support.ts';

const APP_SERVER = fileURLToPath(
  new URL(
    '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts',
    import.meta.url,
  ),
);

/** The agent that runs on Codex, and the one that lists the `codex:delegate` tool. */
export const DIRECT_AGENT = 'codex-direct';
export const DELEGATE_AGENT = 'codex-delegate';

/** How a home is started. `members` and `hosted` both have a workspace directory. */
export type HostKind = 'one-person' | 'members' | 'hosted';
/** The people of a host with members. A one-person host asks nobody who they are. */
export type Actor = keyof typeof IDENTITIES;

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function linesOf(file: string): string[] {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** Runs `body` with an empty `HOME` and a `PATH` that holds no Codex, then puts both back. */
export async function withEmptyHome<Result>(body: () => Promise<Result>): Promise<Result> {
  const { HOME, PATH } = processEnvironment();
  const empty = await mkdtemp(join(tmpdir(), 'interborough-empty-home-'));
  process.env['HOME'] = empty;
  process.env['PATH'] = '/usr/bin:/bin';
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries({ HOME, PATH })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(empty, { recursive: true, force: true });
  }
}

/** Signs the running host in with ChatGPT, through the issuer's fake, and waits until Codex uses it. */
export async function signInToPlan(
  home: Awaited<ReturnType<typeof createCodexHome>>,
  issuer: { authorize(url: URL): string | URLSearchParams },
): Promise<void> {
  const begun = await home.request('administrator', 'POST', '/host/chatgpt/sign-in');
  const { authorizationUrl } = JSON.parse(begun.text) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  await fetch(`${redirect.origin}${redirect.pathname}?${String(issuer.authorize(url))}`);
  await waitUntil(
    async () => {
      const { text } = await home.request('administrator', 'GET', '/host/codex');
      return text.includes('"billing":"plan-token"');
    },
    { message: 'Codex to use the plan' },
  );
}

/** The delegate agent's model: it hands each message to Codex once, then answers. */
const handsToCodex = (() => async (context: GenerateContext) => {
  const messages = context.conversation.getMessages();
  const asked = messages.findLastIndex(({ role }) => role === 'user');
  if (messages.slice(asked).some(({ role }) => role === 'tool-result'))
    return { content: 'Codex has finished.', toolCalls: [] };
  const said = JSON.stringify(messages[asked]?.content);
  const task =
    ['approve-command', 'approve-file'].find((prompt) => said.includes(prompt)) ?? 'hello';
  return {
    content: '',
    toolCalls: [
      {
        id: `call-${crypto.randomUUID()}`,
        name: 'codex:delegate',
        arguments: { task, directory: 'workspace' },
      },
    ],
  };
}) as unknown as NonNullable<HostOptions['resolveProviderGenerate']>;

/** Where everything of one test home is, under its root. */
function pathsOf(root: string) {
  const home = join(root, 'home');
  return {
    home,
    sessions: join(home, 'codex', 'sessions'),
    executable: join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin', 'codex'),
    buildDirectory: join(root, 'build'),
    workingDirectory: join(root, 'work'),
    commandLog: join(root, 'commands.log'),
    childLog: join(root, 'children.log'),
    refusal: join(root, 'refuse-stop'),
  };
}

/** A home folder with the stand-in installed and its daemon listening. No host is started yet. */
export async function createCodexHome() {
  // A socket path must be short, and macOS puts its temporary folder far down.
  const root = await realpath(
    await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'codex-one-')),
  );
  const { home, sessions, executable, buildDirectory, workingDirectory, ...logs } = pathsOf(root);
  const { commandLog, childLog, refusal } = logs;
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const { workspaceId } = bungalow;
  await bungalow.close();
  await mkdir(join(buildDirectory, 'assets'), { recursive: true });
  await writeFile(join(buildDirectory, 'index.html'), '<!doctype html><div id="app"></div>');
  await mkdir(workingDirectory, { recursive: true });
  await mkdir(sessions, { recursive: true, mode: 0o700 });

  const socket = join(sessions, 's.sock');
  await mkdir(dirname(executable), { recursive: true });
  await writeFile(
    executable,
    [
      '#!/bin/sh',
      `echo "$* home=\${CODEX_HOME}" >> ${shellLiteral(commandLog)}`,
      'if [ "$1" = "--version" ]; then',
      `  printf '%s\\n' 'codex-cli ${PINNED_CODEX_VERSION}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then',
      `  if [ "$3" = "stop" ] && [ -f ${shellLiteral(refusal)} ]; then exit 1; fi`,
      `  printf '%s\\n' ${shellLiteral(JSON.stringify({ socketPath: socket, appServerVersion: PINNED_CODEX_VERSION }))}`,
      '  exit 0',
      'fi',
      `export FAKE_LOG_PATH=${shellLiteral(childLog)}`,
      `exec ${shellLiteral(process.execPath)} ${shellLiteral(APP_SERVER)}`,
      '',
    ].join('\n'),
    { mode: 0o700 },
  );

  // The daemon keeps one conversation for every connection, as a server that outlives a host does.
  const received: string[] = [];
  const input = new PassThrough();
  const output = new PassThrough();
  let active: Bun.ServerWebSocket<undefined> | undefined;
  void new FakeAppServer(input, output, {
    home: sessions,
    credential: 'daemon',
    reconnectable: true,
    onReceived: (method) => received.push(method),
  });
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().trimEnd().split('\n')) active?.send(line);
  });
  const daemon = Bun.serve<undefined>({
    unix: socket,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response('Upgrade required', { status: 426 });
    },
    websocket: {
      open(connection) {
        active = connection;
      },
      message(_connection, message) {
        input.write(`${String(message)}\n`);
      },
      close(connection) {
        if (active === connection) active = undefined;
      },
    },
  });

  const client = await openCodexHome(root, workspaceId);
  return {
    ...client,
    /** Every method Codex was sent: the daemon's, then the children's. */
    methods: () => [...received, ...linesOf(childLog)],
    /** Forgets what Codex was asked, and what the host logged, so far. */
    async forget(): Promise<void> {
      received.length = 0;
      client.logged.length = 0;
      await rm(commandLog, { force: true });
      await rm(childLog, { force: true });
    },
    async dispose(): Promise<void> {
      await client.stop();
      await client.people.stop();
      await daemon.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** Starts hosts on a home {@link createCodexHome} made, in this process or in a child of it. */
export async function openCodexHome(root: string, workspaceId: string) {
  const { home, sessions, executable, buildDirectory, workingDirectory, ...logs } = pathsOf(root);
  const runtime = createOffsetRuntime(Date.now());
  const logged: string[] = [];
  let host: Host | undefined;
  let kind: HostKind = 'one-person';
  const directory = hostedAuthentication(workspaceId, hostedMembers(workspaceId));
  const key = await signingKey('current');
  const accessKeys = keyServer([key]);
  const people = await createBrowserSignIn([...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES]);
  /** The session of each person at the host that is running now, on a host with members. */
  const cookies = new Map<Actor, string>();

  /** What makes a host one with members: a workspace directory, and how its people sign in. */
  async function membersOf(as: HostKind): Promise<Partial<HostOptions>> {
    if (as === 'one-person') return {};
    if (as === 'hosted') {
      return {
        environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
        workspaceAuthentication: directory,
        accessIdentity: { now: () => NOW, fetch: accessKeys.fetch },
      };
    }
    // People sign in, because an API key answers no approval.
    return {
      workspaceAuthentication: { workspace: directory.workspace },
      sharedBrowserSignIn: people.options,
    };
  }

  /** Starts the home on the release under test. */
  async function start(as: HostKind, extra: Partial<HostOptions> = {}): Promise<Host> {
    kind = as;
    host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      buildDirectory,
      runtime,
      log: (message) => logged.push(message),
      warn: (message) => logged.push(message),
      resolveProviderGenerate: handsToCodex,
      workspaceId,
      ...(await membersOf(as)),
      ...extra,
    });
    if (as === 'members') {
      for (const actor of ['member', 'administrator'] as const)
        cookies.set(actor, await people.signIn(host.url, actor));
    }
    return host;
  }

  /** Starts the home with Codex available, so it comes to hold what a home that used Codex holds. */
  async function startEarlier(as: HostKind): Promise<Host> {
    const create = codexHost.createCodexHost;
    const earlier = spyOn(codexHost, 'createCodexHost').mockImplementation((options) =>
      create({ ...options, unavailable: undefined }),
    );
    try {
      return await start(as);
    } finally {
      earlier.mockRestore();
    }
  }

  /** One request as `actor`, signed in the way this kind of host asks for. */
  async function request(actor: Actor, method: string, path: string, body?: unknown) {
    const running = host!;
    const headers = new Headers({ 'content-type': 'application/json' });
    if (kind === 'members') {
      headers.set('host', new URL(SHARED_ORIGIN).host);
      headers.set('origin', SHARED_ORIGIN);
      headers.set('cookie', cookies.get(actor)!);
    }
    if (kind === 'hosted') {
      headers.set('host', new URL(PUBLIC_ORIGIN).host);
      headers.set('sec-fetch-site', 'same-origin');
      headers.set('origin', PUBLIC_ORIGIN);
      headers.set('cf-access-jwt-assertion', await signToken(key, claims(IDENTITIES[actor])));
    }
    const response = await fetch(new URL(path, running.url), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  }

  /** One Bureau operation as `actor`: its result, or the fault it was refused with. */
  async function operation<Result>(actor: Actor, method: string, params: object = {}) {
    const answered = await request(actor, 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    const body = JSON.parse(answered.text) as {
      result?: Result;
      error?: { message: string; data?: Record<string, unknown> };
    };
    return { result: body.result, error: body.error };
  }

  /** Sends `content` to `agent` in `threadId` and reads the whole answer. */
  function send(actor: Actor, agent: string, threadId: string, content: string) {
    return request(actor, 'POST', `/bureau/ag-ui/agents/${encodeURIComponent(agent)}/run`, {
      threadId,
      runId: `run-${crypto.randomUUID()}`,
      messages: [{ id: `user-${crypto.randomUUID()}`, role: 'user', content }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    });
  }

  /** Waits for a review of the chat `threadId` and gives its id; `not` skips the one it names. */
  async function pendingReview(threadId: string, not?: string): Promise<string> {
    let found: string | undefined;
    await waitUntil(
      async () => {
        const { result } = await operation<{ reviews: { id: string; sessionId?: string }[] }>(
          'member',
          'bureau.reviews.list',
        );
        found = result?.reviews.find(
          ({ id, sessionId }) => sessionId === threadId && id !== not,
        )?.id;
        return found !== undefined;
      },
      { message: `a review of ${threadId}` },
    );
    return found!;
  }

  /** Resolves the review `id` with an approval. */
  const approve = (id: string) =>
    operation('member', 'bureau.reviews.resolve', { id, decision: 'approve' });

  /** Sends `content` to `agent`; for the delegate agent, also resolves the review of its tool call. */
  async function chat(agent: string, threadId: string, content: string) {
    const sent: Promise<unknown> = send('member', agent, threadId, content);
    // A turn left open when its host stops ends with its connection.
    sent.catch(() => undefined);
    if (agent !== DELEGATE_AGENT) return { call: undefined, answer: sent };
    const call = await pendingReview(threadId);
    // The approved run carries on inside this answer, so it is as long as the run is.
    const answer: Promise<unknown> = operation('member', 'bureau.reviews.resolve', {
      id: call,
      decision: 'approve',
      remember: true,
    });
    answer.catch(() => undefined);
    return { call, answer };
  }

  return {
    root,
    workspaceId,
    home,
    sessions,
    executable,
    logged,
    runtime,
    people,
    /** The host that is running now. */
    host: () => host!,
    start,
    startEarlier,
    async stop() {
      await host?.close();
      host = undefined;
    },
    request,
    operation,
    send,
    pendingReview,
    approve,
    chat,
    /** Has one finished chat with each agent, `saved-<agent>`. */
    async saveChats(): Promise<void> {
      for (const agent of [DIRECT_AGENT, DELEGATE_AGENT]) {
        const { answer } = await chat(agent, `saved-${agent}`, 'hello');
        await answer;
      }
    },
    /**
     * Leaves one turn of each agent, `waiting-<agent>`, on what Codex asks, and a turn of the
     * delegate agent, `asking-<agent>`, on the approval of its call; gives the three reviews.
     */
    async leaveWaiting(): Promise<string[]> {
      const direct = `waiting-${DIRECT_AGENT}`;
      await chat(DIRECT_AGENT, direct, 'approve-command');
      // The first message allowed the tool for the rest of the chat, so the second runs it at once
      // and its turn is inside the call when Codex asks.
      const delegated = `waiting-${DELEGATE_AGENT}`;
      const { call, answer } = await chat(DELEGATE_AGENT, delegated, 'hello');
      await answer;
      send('member', DELEGATE_AGENT, delegated, 'approve-command').catch(() => undefined);
      const asking = `asking-${DELEGATE_AGENT}`;
      send('member', DELEGATE_AGENT, asking, 'hello').catch(() => undefined);
      return [
        await pendingReview(direct),
        await pendingReview(delegated, call),
        await pendingReview(asking),
      ];
    },
    /**
     * Starts the home with Codex available, saves a key, loads the models, and writes both agents
     * with a schedule of each.
     */
    async setUp(as: HostKind): Promise<void> {
      await startEarlier(as);
      await host!.plugins.saveSecret('openai', 'openai-api-key', 'made-up-key');
      const models = await request('administrator', 'GET', '/host/codex/models');
      if (!models.text.includes('codex/gpt-5'))
        throw new Error(`The stand-in's models were not loaded: ${models.text}`);
      const definitions = {
        [DIRECT_AGENT]: {
          name: 'Codex direct',
          description: 'Keeps the notes in order.',
          model: 'codex/gpt-5',
          codex: { workingDirectory },
          instructions: 'Help with the notes.',
        },
        [DELEGATE_AGENT]: {
          name: 'Codex delegate',
          description: 'Plans the work and hands it on.',
          model: 'openai/gpt-4o',
          tools: ['codex:delegate'],
          instructions: 'Hand the work to Codex.',
        },
      };
      for (const [id, definition] of Object.entries(definitions)) {
        const created = await operation('administrator', 'bureau.agents.definitions.create', {
          id,
          definition,
        });
        if (created.error !== undefined)
          throw new Error(`${id} was not created: ${JSON.stringify(created.error)}`);
        const scheduled = await operation('administrator', 'bureau.schedules.create', {
          agentName: id,
          input: 'hello',
          spec: '0 0 1 1 *',
        });
        if (scheduled.error !== undefined)
          throw new Error(`${id} was not scheduled: ${JSON.stringify(scheduled.error)}`);
      }
    },
    /**
     * Has the file of the agent that runs on Codex name `payer`, or none (COR-3265). A saved agent
     * keeps the payer it was made with, so moving it to another is an edit.
     */
    async namePayer(payer: 'plan' | 'api-key' | undefined): Promise<void> {
      const file = join(home, 'agents', `${DIRECT_AGENT}.md`);
      const text = await readFile(file, 'utf8');
      const without = text.replace(/^\s+billing: .*\n/mu, '');
      const named = without.replace(/^codex:\n/mu, `$&  billing: ${payer}\n`);
      await writeFile(file, payer === undefined ? without : named);
    },
    /** Every command the stand-in was started with, and the `CODEX_HOME` it was given. */
    commands: () => linesOf(logs.commandLog),
    /** Makes the stand-in fail when it is told to stop its daemon. */
    refuseStop: () => writeFile(logs.refusal, ''),
  };
}
