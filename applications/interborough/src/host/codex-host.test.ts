import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getCodexModelChoices, getCodexSetup } from '~/src/lib/host-codex.ts';

import { installedConnections, lentPlan } from './codex-connections.test-support.ts';
import { createCodexHost } from './codex-host.ts';
import * as codexProcess from './codex-process.ts';

const signedOut = {
  ...lentPlan,
  status: async () => ({ available: true, signedIn: false, pending: false, models: [] }),
  accessToken: async () => 'unused',
};

test('a remote home offers no Codex, and what it reports parses (COR-3257)', async () => {
  const host = createCodexHost({
    home: undefined,
    enabled: () => true,
    plan: signedOut,
    readOpenAIKey: async () => 'fixture-key',
    connections: installedConnections(),
    bureau: () => undefined,
  });
  await host.restoreModels();

  expect(await host.status()).toEqual({ available: false, release: PINNED_CODEX_VERSION });
  expect(host.plugin.descriptor.enabled).toBe(false);
  expect(await host.ready()).toBe(false);
  expect(await host.modelChoices()).toMatchObject({ enabled: false, models: [] });
});

test('a missing executable is reported as needing setup, in the client’s shape (COR-3257)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  const version = spyOn(codexProcess, 'executableVersion').mockResolvedValue(undefined);
  const host = createCodexHost({
    home,
    enabled: () => true,
    plan: signedOut,
    readOpenAIKey: async () => 'fixture-key',
    connections: installedConnections(),
    bureau: () => undefined,
  });
  const respond = spyOn(globalThis, 'fetch');
  try {
    expect(await host.ready()).toBe(false);
    respond.mockResolvedValueOnce(Response.json(await host.status()));
    expect(await getCodexSetup()).toMatchObject({
      available: true,
      release: PINNED_CODEX_VERSION,
      billing: 'api-key',
      hasApiKey: true,
    });
    respond.mockResolvedValueOnce(Response.json(await host.modelChoices()));
    expect(await getCodexModelChoices()).toEqual({
      enabled: true,
      billing: 'api-key',
      models: [],
    });
  } finally {
    respond.mockRestore();
    version.mockRestore();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('reopens saved Codex models locally and validates the working folder', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  try {
    await mkdir(join(home, 'codex'));
    await writeFile(
      join(home, 'codex', 'models.json'),
      JSON.stringify({
        release: PINNED_CODEX_VERSION,
        billing: 'api-key',
        models: [{ model: 'gpt-5', displayName: 'GPT-5' }],
      }),
    );
    // A list saved by an earlier release is rebuilt at start, with no new step (COR-3257).
    const installed = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, 'codex'), '', { mode: 0o755 });
    const executable = spyOn(codexProcess, 'executableVersion').mockResolvedValue(
      PINNED_CODEX_VERSION,
    );
    const start = spyOn(codexProcess, 'startCodexClient').mockResolvedValue({
      listModels: async () => ({
        data: [{ model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
        nextCursor: null,
      }),
      close: async () => undefined,
    } as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>);
    const host = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        ...lentPlan,
        status: async () => ({ available: true, signedIn: false, pending: false, models: [] }),
        accessToken: async () => {
          throw new Error('No plan is connected.');
        },
      },
      readOpenAIKey: async () => 'fixture-key',
      connections: installedConnections(),
      bureau: () => undefined,
    });
    try {
      await host.restoreModels();
    } finally {
      executable.mockRestore();
      start.mockRestore();
    }

    const definition = {
      name: 'Release notes',
      description: null,
      instructions: '',
      model: 'codex/gpt-5',
      codex: { workingDirectory: home },
      tools: [],
      card: [],
      a2a: false,
    };
    expect(host.resolveFileAgent(definition)).toMatchObject({
      runner: { name: 'codex' },
      descriptor: { provider: 'openai', model: 'gpt-5' },
    });
    expect(
      host.resolveFileAgent({
        ...definition,
        codex: { workingDirectory: join(home, 'missing') },
      }),
    ).toMatchObject({
      code: 'invalid-frontmatter',
      issues: [{ path: 'codex.workingDirectory' }],
    });
    expect(host.resolveFileAgent({ ...definition, model: 'codex/unknown' })).toMatchObject({
      code: 'needs-setup',
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('an unknown ChatGPT account keeps the saved Codex models and says to try again (COR-3428)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  try {
    const installed = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, 'codex'), '', { mode: 0o755 });
    const executable = spyOn(codexProcess, 'executableVersion').mockResolvedValue(
      PINNED_CODEX_VERSION,
    );
    const start = spyOn(codexProcess, 'startCodexClient').mockResolvedValue({
      listModels: async () => ({
        data: [{ model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
        nextCursor: null,
      }),
      close: async () => undefined,
    } as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>);
    try {
      let accountUnknown = false;
      const open = () =>
        createCodexHost({
          home,
          enabled: () => true,
          plan: {
            ...lentPlan,
            status: async () => ({
              available: true,
              pending: false,
              signedIn: !accountUnknown,
              ...(accountUnknown ? { accountUnknown: true } : {}),
              models: [],
            }),
            accessToken: async () => 'unused',
          },
          readOpenAIKey: async () => 'fixture-key',
          connections: installedConnections(),
          bureau: () => undefined,
        });
      // A run that could read the account saves its list, and the host restarts.
      const earlier = open();
      await earlier.modelChoices();
      await earlier.close();
      start.mockClear();
      accountUnknown = true;
      const host = open();
      await host.restoreModels();

      expect(await host.modelChoices()).toMatchObject({
        billing: 'plan-token',
        models: [{ id: 'codex/gpt-5', displayName: 'GPT-5' }],
      });
      const resolved = host.resolveFileAgent({
        name: 'Release notes',
        description: null,
        instructions: '',
        model: 'codex/gpt-5',
        codex: { workingDirectory: home },
        tools: [],
        card: [],
        a2a: false,
      });
      if (resolved === undefined || !('runner' in resolved) || resolved.runner.fork === undefined)
        throw new Error('expected a runner that can reply');
      // A reply starts a client of its own.
      const reply = resolved.runner.fork({ threadId: 'thread-1', lastTurnId: 'turn-1' });
      expect(await rejectionOf(reply)).toMatchObject({
        message: 'Couldn’t check your ChatGPT account. Try again.',
      });
      expect(start).not.toHaveBeenCalled();
    } finally {
      executable.mockRestore();
      start.mockRestore();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a plan the host policy refuses never becomes an API key (COR-3221)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  try {
    const keyReads: string[] = [];
    const host = (status: { signedIn: boolean; planUse?: 'granted'; denied?: 'selection' }) =>
      createCodexHost({
        home,
        enabled: () => true,
        plan: {
          ...lentPlan,
          status: async () => ({ available: true, pending: false, models: [], ...status }),
          accessToken: async () => 'unused',
        },
        readOpenAIKey: async () => {
          keyReads.push('read');
          return 'fixture-key';
        },
        connections: installedConnections(),
        bureau: () => undefined,
      });

    // What the real plan answers when its policy refuses a signed-in plan: a session, no use.
    const refused = await host({
      signedIn: false,
      planUse: 'granted',
      denied: 'selection',
    }).status();
    const noPlan = await host({ signedIn: false }).status();

    expect(refused).toMatchObject({ planNeedsAttention: true, billing: undefined });
    expect(noPlan).toMatchObject({ planNeedsAttention: false, billing: 'api-key' });
    expect(keyReads).toHaveLength(2);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
