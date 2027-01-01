import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { FakeAppServer } from '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts';

import { startHost } from '~/src/host/host.ts';

import { captureDisplayClock, createCodexHostHome } from './capture-host-clock.ts';

const APP_SERVER = new URL(
  '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts',
  import.meta.url,
);

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

/** A ChatGPT plan the host signs in to before the chat is set up. */
export interface CodexChatPlan {
  readonly options: NonNullable<NonNullable<Parameters<typeof startHost>[0]>['chatgptPlan']>;
  signIn(url: URL): Promise<void>;
}

/** A dedicated host exercises the real binary discovery, model catalog and Bureau runner. */
export async function startCodexChatHost(
  buildDirectory: string,
  reconnectable = false,
  plan?: CodexChatPlan,
) {
  const home = await createCodexHostHome(
    process.platform === 'darwin' ? '/tmp' : tmpdir(),
    plan !== undefined ? 'plan' : reconnectable ? 'restartable' : 'fixed',
  );
  const executable = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin', 'codex');
  // A person's project folder lies outside the home.
  const workspace = `${home}-workspace`;
  const removeFolders = async () => {
    await rm(home, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  };
  const lent = join(home, 'lent.log');
  const refusal = join(home, 'refuse-daemon');
  // In a capture the chat's times hold still, across a restart too; otherwise there is no such clock.
  const displayClock = captureDisplayClock();
  const openHost = (port: number) =>
    startHost({
      ...(displayClock === undefined ? {} : { displayClock }),
      environment: { INTERBOROUGH_HOME: home },
      buildDirectory,
      port,
      ...(plan === undefined ? {} : { chatgptPlan: plan.options }),
    });
  let host = await openHost(0).catch(async (error: unknown) => {
    await removeFolders();
    throw error;
  });
  const runningCommands = new Set<() => void>();
  function waitForCommand() {
    const { promise, resolve } = Promise.withResolvers<void>();
    runningCommands.add(resolve);
    return promise.finally(() => runningCommands.delete(resolve));
  }
  function releaseCommands() {
    for (const release of runningCommands) release();
  }
  // How many `turn/steer` requests the fake has received. The runner claims a message sent during a
  // turn on its next poll, so a test that acts on the turn next waits for the steer to arrive.
  let steers = 0;
  const onReceived = (method: string) => {
    if (method === 'turn/steer') steers += 1;
  };
  let daemon: ReturnType<typeof startFakeDaemon> | undefined;
  try {
    const codexHome = join(home, 'codex', 'sessions');
    await mkdir(codexHome, { recursive: true, mode: 0o700 });
    const realHome = await realpath(codexHome);
    const socket = join(realHome, 'test.sock');
    daemon = startFakeDaemon(realHome, socket, reconnectable, waitForCommand, onReceived);
    await mkdir(dirname(executable), { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(
      executable,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then',
        `  printf '%s\n' 'codex-cli ${PINNED_CODEX_VERSION}'`,
        '  exit 0',
        'fi',
        // What each start was lent: the plan's token or the key, never its value.
        `echo "\${ACCESS_TOKEN:+plan}\${OPENAI_API_KEY:+key}" >> ${shellLiteral(lent)}`,
        'if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then',
        `  if rm ${shellLiteral(refusal)} 2>/dev/null; then exit 1; fi`,
        `  printf '%s\n' ${shellLiteral(JSON.stringify({ socketPath: socket, appServerVersion: PINNED_CODEX_VERSION }))}`,
        '  exit 0',
        'fi',
        `exec ${shellLiteral(process.execPath)} ${shellLiteral(fileURLToPath(APP_SERVER))}`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    await plan?.signIn(host.url);
    await host.plugins.saveSecret('openai', 'openai-api-key', 'fixture-codex-chat-key');
    const models = await fetch(new URL('/host/codex/models', host.url));
    const selected = (await models.json()) as { models?: { id: string }[] };
    if (!models.ok || selected.models?.[0]?.id !== 'codex/gpt-5') {
      throw new Error('The Codex test model was not loaded.');
    }
    const definition = await fetch(new URL('/bureau/jsonrpc', host.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.agents.definitions.create',
        params: {
          id: 'codex-chat-proof',
          definition: {
            name: 'Codex Chat Proof',
            model: 'codex/gpt-5',
            codex: { workingDirectory: workspace },
            instructions: 'Help with the notes.',
          },
        },
      }),
    });
    const result = (await definition.json()) as { error?: { message: string } };
    if (!definition.ok || result.error !== undefined)
      throw new Error(result.error?.message ?? 'Could not create the test agent.');
    return {
      get url() {
        return host.url;
      },
      async restart() {
        const port = Number(host.url.port);
        await host.close();
        host = await openHost(port);
        return host.url;
      },
      releaseCommands,
      generateFor: (selection: Parameters<typeof host.generateFor>[0]) =>
        host.generateFor(selection),
      catalog: () => host.bureau.models.catalog().descriptors,
      /** The daemon's next command fails, as one that cannot start does. */
      refuseNextDaemonCommand: () => writeFile(refusal, ''),
      /** Forgets what was lent so far. */
      forgetLent: () => writeFile(lent, ''),
      /** What each Codex process started since was lent: `plan`, `key` or nothing. */
      async lentSince(): Promise<string[]> {
        const text = await readFile(lent, 'utf8').catch(() => '');
        return text.split('\n').filter((line) => line !== '');
      },
      steersReceived: () => steers,
      workspace,
      async close() {
        releaseCommands();
        try {
          await host.close();
        } finally {
          await daemon?.stop(true);
          await removeFolders();
        }
      },
    };
  } catch (error) {
    await Promise.allSettled([host.close(), daemon?.stop(true)]);
    await removeFolders();
    throw error;
  }
}

function startFakeDaemon(
  home: string,
  unix: string,
  reconnectable: boolean,
  waitForCommand: () => Promise<void>,
  onReceived: (method: string) => void,
) {
  interface Client {
    input: PassThrough;
    server?: FakeAppServer;
  }
  function attach(client: Client, send: (line: string) => void) {
    const output = new PassThrough();
    client.server = new FakeAppServer(client.input, output, {
      home,
      credential: 'fixture-codex-chat-key',
      reconnectable,
      waitForCommand,
      onReceived,
    });
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().trimEnd().split('\n')) send(line);
    });
  }
  const shared = reconnectable ? { input: new PassThrough() } : undefined;
  let activeSocket: Bun.ServerWebSocket<Client> | undefined;
  if (shared !== undefined) {
    attach(shared, (line) => {
      activeSocket?.send(line);
    });
  }
  return Bun.serve<Client>({
    unix,
    fetch(request, server) {
      const data = shared ?? { input: new PassThrough() };
      if (server.upgrade(request, { data })) return;
      return new Response('Upgrade required', { status: 426 });
    },
    websocket: {
      open(connection) {
        if (shared !== undefined) {
          activeSocket = connection;
        } else {
          attach(connection.data, (line) => {
            connection.send(line);
          });
        }
      },
      message(connection, message) {
        connection.data.input.write(`${String(message)}\n`);
      },
      close(connection) {
        if (shared === undefined) connection.data.input.end();
        if (activeSocket === connection) activeSocket = undefined;
      },
    },
  });
}
