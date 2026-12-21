import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { FakeAppServer } from '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts';

import { startHost } from '~/src/host/host.ts';

import { captureHostRuntime, createCodexHostHome } from './capture-host-clock.ts';

const APP_SERVER = new URL(
  '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts',
  import.meta.url,
);

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

/** A dedicated host exercises the real binary discovery, model catalog and Bureau runner. */
export async function startCodexChatHost(buildDirectory: string, reconnectable = false) {
  const home = await createCodexHostHome(
    process.platform === 'darwin' ? '/tmp' : tmpdir(),
    reconnectable,
  );
  // In a capture the host stamps on the capture clock, so a message, an approval and a step read the
  // same in every capture of one revision (COR-3319).
  const runtime = captureHostRuntime();
  const executable = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin', 'codex');
  const workspace = join(home, 'workspace');
  const openHost = (port: number) =>
    startHost({
      environment: { INTERBOROUGH_HOME: home },
      buildDirectory,
      port,
      ...(runtime === undefined ? {} : { runtime }),
    });
  let host = await openHost(0).catch(async (error: unknown) => {
    await rm(home, { recursive: true, force: true });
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
        'if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then',
        `  printf '%s\n' ${shellLiteral(JSON.stringify({ socketPath: socket, appServerVersion: PINNED_CODEX_VERSION }))}`,
        '  exit 0',
        'fi',
        `exec ${shellLiteral(process.execPath)} ${shellLiteral(fileURLToPath(APP_SERVER))}`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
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
      steersReceived: () => steers,
      workspace,
      async close() {
        releaseCommands();
        try {
          await host.close();
        } finally {
          await daemon?.stop(true);
          await rm(home, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await Promise.allSettled([host.close(), daemon?.stop(true)]);
    await rm(home, { recursive: true, force: true });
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
