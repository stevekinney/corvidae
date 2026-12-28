import { CodexStartError, PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { chatgptEligibility } from '@lostgradient/host-eligibility';
import type { ExternalRunner, ExternalTurnInput } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { existsSync } from 'node:fs';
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

/** What the home holds: a signed-in plan, a saved key, or a sign-in that expired. */
interface Accounts {
  plan: boolean;
  key: boolean;
  expired?: boolean;
  /** Nobody can read which account is signed in. */
  unreadable?: boolean;
}

/**
 * A Codex host over accounts a test changes, and a client that lists one model. It counts every
 * client it starts; a turn needs the server's record in the sessions folder first, which is absent
 * for as long as none was.
 */
async function payerHost(accounts: Accounts) {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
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
      status: async () => ({
        available: true,
        signedIn: accounts.plan,
        ...(accounts.expired === true ? { expired: true } : {}),
        ...(accounts.unreadable === true ? { accountUnknown: true } : {}),
        pending: false,
        models: [],
      }),
      accessToken: async () => 'unused',
    },
    readOpenAIKey: async () => (accounts.key ? 'fixture-key' : undefined),
    connections: installedConnections(),
    bureau: () => undefined,
  });
  await host.restoreModels();
  await host.modelChoices();
  const resolve = (billing?: 'plan' | 'api-key') =>
    host.resolveFileAgent({
      name: 'Release notes',
      description: null,
      instructions: '',
      model: 'codex/gpt-5',
      codex: { workingDirectory: home, ...(billing === undefined ? {} : { billing }) },
      tools: [],
      card: [],
      a2a: false,
    });
  return {
    host,
    start,
    resolve,
    /** Who pays for an agent that names no payer, or `undefined` when Codex cannot run it. */
    payer: () => {
      const resolved = resolve();
      return resolved !== undefined && 'descriptor' in resolved
        ? resolved.descriptor.provider
        : undefined;
    },
    /** Whether Codex's server was ever started for a turn. */
    served: () => existsSync(join(home, 'codex', 'sessions', 'interborough-daemon-binding')),
    async dispose() {
      executable.mockRestore();
      start.mockRestore();
      await host.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

/** Runs one turn of `runner` to its end, as Bureau does. */
async function drain(runner: ExternalRunner): Promise<void> {
  const turn = runner.runTurn({
    runId: 'run-1',
    message: 'go',
    history: new Conversation().current,
    state: undefined,
    approvals: {} as ExternalTurnInput['approvals'],
    claimInput: async () => [],
    signal: new AbortController().signal,
  });
  for await (const _event of turn);
}

test.each([
  {
    named: 'plan',
    before: { plan: true, key: true },
    after: { plan: false, key: true },
    says: 'This agent is set to use your ChatGPT plan, but Codex isn’t using it now. Sign in with ChatGPT to run it.',
  },
  {
    named: 'api-key',
    before: { plan: false, key: true },
    after: { plan: true, key: true },
    says: 'This agent is set to use your OpenAI API key, but Codex isn’t using it now. Sign out of ChatGPT to run it.',
  },
  {
    named: 'api-key',
    before: { plan: false, key: true },
    after: { plan: false, key: false },
    says: 'This agent is set to use your OpenAI API key, but no key is saved. Add one to run it.',
  },
  {
    named: 'api-key',
    before: { plan: false, key: true },
    after: { plan: true, key: false },
    says: 'This agent is set to use your OpenAI API key, but no key is saved. Sign out of ChatGPT and add one to run it.',
  },
  // The key is saved and no plan is in use, so only the sign-in that needs attention is in the way.
  {
    named: 'api-key',
    before: { plan: false, key: true },
    after: { plan: false, key: true, expired: true },
    says: 'This agent is set to use your OpenAI API key, but Codex isn’t using it now. Sign out of ChatGPT to run it.',
  },
] as const)(
  'an agent that names $named is refused while Codex would not use it, plan $after.plan, key $after.key (COR-3265)',
  async ({ named, before, after, says }) => {
    const accounts: Accounts = { ...before };
    const codex = await payerHost(accounts);
    try {
      const built = codex.resolve(named);
      if (built === undefined || !('runner' in built)) throw new Error('expected a runner');
      expect(built.billing).toBe(named);

      Object.assign(accounts, after);
      codex.start.mockClear();
      // The agent was built before the change, and is asked for a turn after it.
      const refusal = {
        message:
          after.plan || named === 'plan'
            ? 'The Codex credential changed. Reload Codex models before continuing.'
            : 'Install Codex and add a credential before using it.',
      };
      expect(await rejectionOf(drain(built.runner))).toMatchObject(refusal);
      expect(codex.start).not.toHaveBeenCalled();
      expect(codex.served()).toBe(false);

      await codex.host.refreshAccount();
      // The host holds the new payer now, and the agent built on the earlier one still does not use it.
      codex.start.mockClear();
      expect(await rejectionOf(drain(built.runner))).toMatchObject(refusal);
      expect(codex.start).not.toHaveBeenCalled();
      const refused = codex.resolve(named);
      expect(refused).toMatchObject({
        code: 'needs-setup',
        message: says,
        issues: [{ path: 'codex.billing', message: says }],
      });
      expect(refused).not.toHaveProperty('runner');
      expect(codex.served()).toBe(false);
    } finally {
      await codex.dispose();
    }
  },
);

test('an agent on the key says to add one once a sign-in that needed attention is gone (COR-3265)', async () => {
  const accounts: Accounts = { plan: false, key: false, expired: true };
  const codex = await payerHost(accounts);
  try {
    await codex.host.refreshAccount();
    expect(codex.resolve('api-key')).toMatchObject({
      message: expect.stringContaining('Sign out'),
    });
    // Codex has no payer before or after this, so only what is missing changes.
    accounts.expired = false;
    await codex.host.refreshAccount();
    expect(codex.resolve('api-key')).toMatchObject({ message: expect.stringContaining('Add one') });
  } finally {
    await codex.dispose();
  }
});

test('an agent on the key is told about a key added or removed while the plan pays (COR-3265)', async () => {
  const accounts: Accounts = { plan: true, key: false };
  const codex = await payerHost(accounts);
  const says = () => (codex.resolve('api-key') as { message: string }).message;
  try {
    expect(says()).toContain('Sign out of ChatGPT and add one to run it.');
    accounts.key = true;
    await codex.host.refreshAccount();
    expect(says()).toContain('Sign out of ChatGPT to run it.');
    accounts.key = false;
    await codex.host.refreshAccount();
    expect(says()).toContain('Sign out of ChatGPT and add one to run it.');
    expect(codex.payer()).toBe('chatgpt');
  } finally {
    await codex.dispose();
  }
});

test('an account nobody can read changes no payer, and is never one that has none (COR-3265)', async () => {
  const accounts: Accounts = { plan: true, key: true };
  const codex = await payerHost(accounts);
  try {
    Object.assign(accounts, { plan: false, unreadable: true });
    codex.start.mockClear();
    await codex.host.refreshAccount();
    expect(codex.payer()).toBe('chatgpt');
    expect(codex.resolve('plan')).toMatchObject({ billing: 'plan' });
    expect(codex.resolve('api-key')).toMatchObject({ code: 'needs-setup' });
    expect(codex.start).not.toHaveBeenCalled();

    // Once it can be read, what it says holds.
    accounts.unreadable = false;
    await codex.host.refreshAccount();
    expect(codex.payer()).toBe('openai');
  } finally {
    await codex.dispose();
  }

  const unread = await payerHost({ plan: false, key: true, unreadable: true });
  try {
    expect(unread.resolve()).toMatchObject({
      code: 'needs-setup',
      message: 'Choose a model that is available in Codex.',
    });
  } finally {
    await unread.dispose();
  }
});

test('an agent that names no payer says how to give Codex one, once it has none (COR-3265)', async () => {
  const accounts = { plan: true, key: false };
  const codex = await payerHost(accounts);
  try {
    accounts.plan = false;
    await codex.host.refreshAccount();
    const says =
      'This agent runs on Codex, but Codex has no account to use now. Sign in with ChatGPT or add an OpenAI API key to run it.';
    expect(codex.resolve()).toEqual({
      code: 'needs-setup',
      message: says,
      issues: [{ path: 'codex.billing', message: says }],
    });
  } finally {
    await codex.dispose();
  }
});

test('an agent that names no payer runs on the plan first, and on the key without one (COR-3265)', async () => {
  const accounts = { plan: true, key: false };
  const codex = await payerHost(accounts);
  try {
    const seen: [string, string | undefined][] = [['only a plan', codex.payer()]];
    const change = async (name: string, next: Partial<typeof accounts>) => {
      Object.assign(accounts, next);
      await codex.host.refreshAccount();
      seen.push([name, codex.payer()]);
    };
    await change('both', { key: true });
    await change('signed out, with a key', { plan: false });
    await change('neither', { key: false });
    await change('only a key', { key: true });
    await change('both again', { plan: true });
    expect(seen).toEqual([
      ['only a plan', 'chatgpt'],
      ['both', 'chatgpt'],
      ['signed out, with a key', 'openai'],
      ['neither', undefined],
      ['only a key', 'openai'],
      ['both again', 'chatgpt'],
    ]);
  } finally {
    await codex.dispose();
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
