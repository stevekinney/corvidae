import { CodexStartError, PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { chatgptEligibility } from '@lostgradient/host-eligibility';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
      closed: Promise.resolve(),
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
      closed: Promise.resolve(),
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

test('a saved model list is offered only to whom it was saved for (COR-3257)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  const file = join(home, 'codex', 'models.json');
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
    closed: Promise.resolve(),
  } as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>);
  const account = { signedIn: true, id: 'account-1', label: 'label-1' };
  const offered = async () => {
    const host = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        ...lentPlan,
        status: async () => ({
          available: true,
          pending: false,
          signedIn: account.signedIn,
          models: [],
        }),
        lentIdentity: async () => ({ accountId: account.id, label: account.label }),
        accessToken: async () => 'unused',
      },
      readOpenAIKey: async () => 'fixture-key',
      connections: installedConnections(),
      bureau: () => undefined,
    });
    try {
      // A start tries the fetch and keeps only the saved list when it fails.
      await host.restoreModels();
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
      return resolved !== undefined && 'runner' in resolved ? ['codex/gpt-5'] : [];
    } finally {
      await host.close();
    }
  };
  try {
    // The first list comes from a fetch.
    const first = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        ...lentPlan,
        status: async () => ({ available: true, pending: false, signedIn: true, models: [] }),
        lentIdentity: async () => ({ accountId: 'account-1', label: 'label-1' }),
        accessToken: async () => 'unused',
      },
      readOpenAIKey: async () => 'fixture-key',
      connections: installedConnections(),
      bureau: () => undefined,
    });
    await first.modelChoices();
    await first.close();
    expect(await offered()).toHaveLength(1);
    const saved = await readFile(file, 'utf8');
    // Nothing can be fetched from here on, so only the saved list could be offered.
    start.mockRejectedValue(new Error('No client starts.'));
    expect(await offered()).toHaveLength(1);

    const changes: ReadonlyArray<readonly [string, () => Promise<void> | void]> = [
      ['another account', () => void (account.id = 'account-2')],
      ['another revision', () => void (account.label = 'label-2')],
      ['another billing source', () => void (account.signedIn = false)],
      ['another release', () => writeFile(file, saved.replace(PINNED_CODEX_VERSION, '0.0.1'))],
      ['a truncated file', () => writeFile(file, saved.slice(0, -10))],
      ['a malformed file', () => writeFile(file, '{"models":"gpt-5"}')],
      [
        'an old shape',
        () => writeFile(file, JSON.stringify({ release: PINNED_CODEX_VERSION, models: ['gpt-5'] })),
      ],
    ];
    for (const [name, change] of changes) {
      Object.assign(account, { signedIn: true, id: 'account-1', label: 'label-1' });
      await writeFile(file, saved);
      await change();
      expect([name, await offered()]).toEqual([name, []]);
    }
  } finally {
    executable.mockRestore();
    start.mockRestore();
    await rm(home, { recursive: true, force: true });
  }
});

test('removes stored projects from the sessions home before a child of its own starts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  const sessions = join(home, 'codex', 'sessions');
  const executable = spyOn(codexProcess, 'executableVersion').mockResolvedValue(
    PINNED_CODEX_VERSION,
  );
  const atStart: string[] = [];
  const start = spyOn(codexProcess, 'startCodexClient').mockImplementation(async () => {
    atStart.push(await readFile(join(sessions, 'config.toml'), 'utf8'));
    // What a child that cannot start throws, which reaches the caller with its own message.
    throw new CodexStartError('No child in this test.');
  });
  try {
    await mkdir(sessions, { recursive: true });
    const installed = join(home, 'codex', PINNED_CODEX_VERSION, 'node_modules', '.bin');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, 'codex'), '', { mode: 0o755 });
    // The first child is the one that lists the models.
    start.mockImplementationOnce(
      async () =>
        ({
          listModels: async () => ({
            data: [{ model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
            nextCursor: null,
          }),
          close: async () => undefined,
          closed: Promise.resolve(),
        }) as unknown as Awaited<ReturnType<typeof codexProcess.startCodexClient>>,
    );
    await writeFile(
      join(sessions, 'config.toml'),
      '[projects."/work/app"]\ntrust_level = "trusted"\n',
    );
    const host = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        ...lentPlan,
        status: async () => ({ available: true, signedIn: false, pending: false, models: [] }),
        accessToken: async () => 'unused',
      },
      readOpenAIKey: async () => 'fixture-key',
      connections: installedConnections(),
      bureau: () => undefined,
    });
    // A start records the saved key as chosen, and the list is then fetched with it.
    await host.restoreModels();
    await host.modelChoices();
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

    const reply = resolved.runner.fork({ threadId: 'thread-1', lastTurnId: 'turn-1' });
    expect(await rejectionOf(reply)).toMatchObject({ message: 'No child in this test.' });
    expect(atStart).toHaveLength(1);
    expect(atStart[0]).not.toContain('projects');
  } finally {
    executable.mockRestore();
    start.mockRestore();
    await rm(home, { recursive: true, force: true });
  }
});

test('a plan the host policy refuses never becomes an API key (COR-3221)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  try {
    const keyReads: string[] = [];
    const selected = installedConnections();
    await chatgptEligibility(
      { ...selected, deployment: selected.workspace },
      { account: () => 'account-1', revision: () => 0, readCredential: async () => 'unused' },
      selected.planId,
    ).select(selected.planId);
    const host = (
      status: { signedIn: boolean; planUse?: 'granted'; denied?: 'selection' },
      connections = installedConnections(),
    ) =>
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
        connections,
        bureau: () => undefined,
      });

    // What the real plan answers when its policy refuses a signed-in plan: a session, no use.
    const chats = { signedIn: false, planUse: 'granted', denied: 'selection' } as const;
    const refused = await host(chats).status();
    // Where the plan has a selection the chats alone have spent, Codex judges it for itself.
    const chatsStopped = await host(chats, selected).status();
    const noPlan = await host({ signedIn: false }).status();

    expect(refused).toMatchObject({ planNeedsAttention: true, billing: undefined });
    expect(chatsStopped).toMatchObject({ planNeedsAttention: false, billing: 'plan-token' });
    expect(noPlan).toMatchObject({ planNeedsAttention: false, billing: 'api-key' });
    expect(keyReads).toHaveLength(3);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
