import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startHost } from '~/src/host/host.ts';

const APP_SERVER = new URL(
  '../../../../packages/codex-app-server/src/fake-app-server.test-support.ts',
  import.meta.url,
);

function shellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

/** A dedicated host exercises the real binary discovery, model catalog and Bureau runner. */
export async function startCodexChatHost(home: string, buildDirectory: string) {
  const executable = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin', 'codex');
  const workspace = join(home, 'workspace');
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: home },
    buildDirectory,
    port: 0,
  });
  try {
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
    return host;
  } catch (error) {
    await host.close();
    throw error;
  }
}
