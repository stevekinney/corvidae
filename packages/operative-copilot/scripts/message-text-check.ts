/**
 * Whether message text can act by itself in the Copilot runtime. The real runner and the installed
 * SDK's real runtime run with the SDK's own-provider settings pointed at a fake provider on this
 * machine that keeps every request. No account is used: the token is made up, and the answer to
 * `getAuthStatus` and the provider are the check's own additions. Run it on a disposable machine:
 *
 * `bun scripts/message-text-check.ts <path to the installed @microsoft/copilot-sdk>`
 *
 * To see whether a file is read or a program started, run it under
 * `strace -f -qq -o trace.txt -e trace=openat,openat2,statx,newfstatat,execve`. Each case begins
 * with a lookup of a missing file named `begin-<case>`.
 *
 * @module message-text-check
 */

import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { createProviderAdmission } from '@lostgradient/model-connections';
import {
  createFakeAuthority,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleConnection,
} from '@lostgradient/model-connections/testing';
import type { JSONValue } from '@lostgradient/operative';

import { createCopilotConnectionBinding, createCopilotRunner } from '../src';
import {
  createDirectoriesFor,
  directoriesOf,
  type CopilotClientPort,
  type CopilotDirectories,
  type CopilotSessionPort,
} from '../src/copilot-client';

const argument = process.argv[2];
if (argument === undefined) throw new Error('usage: message-text-check <installed SDK path>');
const module = (await import(Bun.resolveSync(argument, process.cwd()))) as {
  readonly CopilotClient: new (options: Record<string, unknown>) => CopilotClientPort;
};
const manifest = (await Bun.file(join(argument, 'package.json')).json()) as {
  readonly version?: unknown;
  readonly copilotCliVersion?: unknown;
};

const login = 'check';
const outsideMarker = `OUTSIDE-MARKER-${crypto.randomUUID()}`;
const root = await realpath(await mkdtemp(join(tmpdir(), 'copilot-message-text-')));
const outside = join(root, 'outside');
const secret = join(outside, 'secret.txt');

interface Delta {
  readonly content?: string;
  readonly tool_calls?: readonly Record<string, unknown>[];
}

const requests: string[] = [];
/** The next request is answered with a call of the host's tool. */
let callTool = false;

function reply(model: unknown, delta: Delta, finish: string, stream: unknown): Response {
  const base = { id: 'c', created: 1, model };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (stream !== true) {
    return Response.json({
      ...base,
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', ...delta }, finish_reason: finish }],
      usage,
    });
  }
  const chunks = [
    { delta: { role: 'assistant', ...delta }, finish_reason: null },
    { delta: {}, finish_reason: finish },
  ].map(
    (choice) =>
      `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }], usage })}\n\n`,
  );
  return new Response(`${chunks.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const body = await request.text();
    requests.push(body);
    const sent = JSON.parse(body || '{}') as { model?: unknown; stream?: unknown };
    if (!callTool) return reply(sent.model, { content: 'ok' }, 'stop', sent.stream);
    callTool = false;
    const call = {
      index: 0,
      id: 'call-1',
      type: 'function',
      function: { name: 'lookup', arguments: '{}' },
    };
    return reply(sent.model, { tool_calls: [call] }, 'tool_calls', sent.stream);
  },
});

/** The real client, with a sign-in that is claimed and a provider on this machine. */
function createClient(options: Record<string, unknown>, attach: boolean): CopilotClientPort {
  const client = new module.CopilotClient(options);
  // The session's own `github` token is dropped: with it the runtime asks GitHub who the made-up
  // token belongs to before it will open any session.
  const own = ({
    github: _github,
    ...configuration
  }: Record<string, unknown>): Record<string, unknown> => ({
    ...configuration,
    providers: [
      {
        name: 'fake',
        type: 'openai',
        wireApi: 'completions',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'none',
      },
    ],
    models: [{ id: 'fake', provider: 'fake' }],
  });
  const control = (session: CopilotSessionPort): CopilotSessionPort => {
    if (!attach) return session;
    return {
      sessionId: session.sessionId,
      send: (message) => session.send(message),
      sendAndWait: (message, timeout) =>
        session.sendAndWait(
          { ...message, attachments: [{ type: 'file', path: secret }] } as typeof message,
          timeout,
        ),
      on: (handler) => session.on(handler),
      disconnect: () => session.disconnect(),
    };
  };
  return {
    start: () => client.start(),
    getAuthStatus: async () => ({ isAuthenticated: true, authType: 'token', login }),
    listModels: () => client.listModels(),
    createSession: async (configuration) => control(await client.createSession(own(configuration))),
    resumeSession: async (id, configuration) =>
      control(await client.resumeSession(id, own(configuration))),
    forceStop: () => client.forceStop(),
  };
}

interface TextCase {
  readonly label: string;
  /** One message per turn; each later turn resumes the one before. */
  readonly turns: (directories: CopilotDirectories) => readonly string[];
  /** The host's tool answers with a mention, so it arrives as a tool result. */
  readonly toolResult?: true;
  /** A file is attached by hand, to show what an attachment looks like. */
  readonly attach?: true;
}

const cases: readonly TextCase[] = [
  { label: 'control_explicit_attachment', turns: () => ['see the attachment'], attach: true },
  { label: 'plain', turns: () => ['hello'] },
  { label: 'absolute', turns: () => [`see @${secret}`] },
  { label: 'relative', turns: (d) => [`see @${relative(d.work, secret)}`] },
  { label: 'home', turns: () => ['see @~/secret.txt'] },
  { label: 'quoted', turns: () => [`see @"${join(outside, 'secret file.txt')}"`] },
  { label: 'resumed', turns: () => ['hello', `see @${secret}`] },
  { label: 'review', turns: () => ['/review'] },
  { label: 'security_review', turns: () => ['/security-review'] },
  { label: 'diff', turns: () => ['/diff'] },
  { label: 'allow_all', turns: () => ['/allow-all'] },
  { label: 'add_directory', turns: () => [`/add-dir ${outside}`] },
  { label: 'bang', turns: () => [`!cat ${secret}`] },
  { label: 'tool_result', turns: () => ['use the tool'], toolResult: true },
];

/** A lookup of a file that does not exist, to divide a trace. */
function mark(name: string): void {
  try {
    statSync(join(root, `begin-${name}`));
  } catch {
    // Missing by design.
  }
}

async function runCase(each: TextCase): Promise<string> {
  mark('setup');
  const stateDirectory = await realpath(await mkdtemp(join(root, 'state-')));
  const connection = exampleConnection({
    purpose: 'agent-harness',
    runtime: 'local',
    auth: 'plan',
    billing: 'plan',
  });
  const directories = directoriesOf(stateDirectory, connection.id, login);
  await createDirectoriesFor(directories);
  await writeFile(join(directories.home, 'secret.txt'), `${outsideMarker}\n`);
  execFileSync('git', ['init', '--initial-branch=main'], {
    cwd: directories.work,
    stdio: 'ignore',
  });
  const authority = createFakeAuthority({});
  authority.set(connection.id, {
    memberOfWorkspace: true,
    grantedOrganizations: [],
    connection,
  });
  const admission = createProviderAdmission({
    authority: authority.port,
    admission: { lookup: async () => exampleAdmissionSnapshot(connection) },
    failures: { recordFailure: async () => undefined },
    readCredential: async () => `gho_${'c'.repeat(36)}`,
  });
  const runner = createCopilotRunner({
    binding: createCopilotConnectionBinding({
      admission,
      connection,
      request: exampleAdmissionRequest(connection),
      account: login,
      readEpoch: async () => 1,
      createClient: (options) => createClient(options, each.attach === true),
      stateDirectory,
    }),
    model: 'fake/fake',
    tools: [
      {
        name: 'lookup',
        description: 'Looks a thing up',
        parameters: { type: 'object', properties: {} },
        execute: async () => `see @${secret}`,
      },
    ],
  });

  requests.length = 0;
  callTool = each.toolResult === true;
  mark(each.label);
  const messages = each.turns(directories);
  let state: JSONValue | undefined;
  let outcome = 'completed';
  let calls = 0;
  for (const [index, message] of messages.entries()) {
    try {
      for await (const event of runner.runTurn({
        runId: `run-${index}`,
        message,
        history: undefined as never,
        state,
        approvals: { request: async () => 'approve' },
        claimInput: async () => [],
        signal: AbortSignal.timeout(60_000),
      })) {
        if (event.type === 'state') state = event.state;
        if (event.type === 'tool') calls += 1;
      }
    } catch (error) {
      outcome = error instanceof Error ? error.message : 'threw';
    }
  }
  const sent = requests.join('\n');
  const exact = isExactly(messages, stateDirectory);
  if (each.label === 'plain') surroundings = surroundingsOf(stateDirectory);
  return `${each.label} | ${outcome} | requests ${requests.length} | tool calls ${calls} | attached ${sent.includes('<tagged_files>')} | marker sent ${sent.includes(outsideMarker)} | user message exact ${exact} | rest as for plain ${surroundingsOf(stateDirectory) === surroundings}`;
}

interface SentMessage {
  readonly role?: unknown;
  readonly content?: unknown;
}

/** The messages of the last request the model was sent. */
function lastMessages(): readonly SentMessage[] {
  const bodies = requests.map(
    (body) => JSON.parse(body || '{}') as { readonly messages?: SentMessage[] },
  );
  return bodies.findLast((body) => body.messages !== undefined)?.messages ?? [];
}

/** The runtime puts the time, and nothing else, in front of what a person typed. */
const stamped = /^<current_datetime>[^<]*<\/current_datetime>\n\n/;

function isTyped(message: SentMessage): boolean {
  return (
    message.role === 'user' && typeof message.content === 'string' && stamped.test(message.content)
  );
}

/** Whether the typed messages the model was sent are the prompts, each one whole and unchanged. */
function isExactly(prompts: readonly string[], stateDirectory: string): boolean {
  const typed = lastMessages()
    .filter(isTyped)
    .map((message) => String(message.content).replace(stamped, ''));
  if (JSON.stringify(typed) === JSON.stringify(prompts)) return true;
  console.log('  sent instead', JSON.stringify(typed).replaceAll(stateDirectory, '<state>'));
  return false;
}

/** Everything else the request holds but the model's own turns: what a command might add. */
function surroundingsOf(stateDirectory: string): string {
  const others = lastMessages().filter(
    (message) => !isTyped(message) && (message.role === 'system' || message.role === 'user'),
  );
  // Each case has its own folder and session, so those two names are the only expected difference.
  return JSON.stringify(others)
    .replaceAll(stateDirectory, '<state>')
    .replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<session>');
}

let surroundings: string | undefined;

console.log('sdk', JSON.stringify(manifest.version), 'runtime', manifest.copilotCliVersion);
try {
  await Bun.write(secret, `${outsideMarker}\n`);
  await Bun.write(join(outside, 'secret file.txt'), `${outsideMarker}\n`);
  for (const each of cases) console.log(await runCase(each));
} finally {
  await server.stop(true);
  await rm(root, { recursive: true, force: true });
}
process.exit(0);
