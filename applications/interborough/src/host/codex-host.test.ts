import { PINNED_CODEX_VERSION } from '@lostgradient/codex-app-server';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCodexHost } from './codex-host.ts';
import * as codexProcess from './codex-process.ts';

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
    const host = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        status: async () => ({ available: true, signedIn: false, pending: false, models: [] }),
        accessToken: async () => {
          throw new Error('No plan is connected.');
        },
      },
      readOpenAIKey: async () => 'fixture-key',
      bureau: () => undefined,
    });
    await host.restoreModels();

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
    await mkdir(join(home, 'codex'));
    await writeFile(
      join(home, 'codex', 'models.json'),
      JSON.stringify({
        release: PINNED_CODEX_VERSION,
        billing: 'plan-token',
        models: [{ model: 'gpt-5', displayName: 'GPT-5' }],
      }),
    );
    const executable = spyOn(codexProcess, 'executableVersion').mockResolvedValue(
      PINNED_CODEX_VERSION,
    );
    const start = spyOn(codexProcess, 'startCodexClient');
    try {
      const host = createCodexHost({
        home,
        enabled: () => true,
        plan: {
          status: async () => ({
            available: true,
            pending: false,
            signedIn: false,
            accountUnknown: true,
            models: [],
          }),
          accessToken: async () => 'unused',
        },
        readOpenAIKey: async () => 'fixture-key',
        bureau: () => undefined,
      });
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

test('removes stored projects from the sessions home before a child of its own starts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interborough-codex-'));
  const sessions = join(home, 'codex', 'sessions');
  const executable = spyOn(codexProcess, 'executableVersion').mockResolvedValue(
    PINNED_CODEX_VERSION,
  );
  const atStart: string[] = [];
  const start = spyOn(codexProcess, 'startCodexClient').mockImplementation(async () => {
    atStart.push(await readFile(join(sessions, 'config.toml'), 'utf8'));
    throw new Error('No child in this test.');
  });
  try {
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(home, 'codex', 'models.json'),
      JSON.stringify({
        release: PINNED_CODEX_VERSION,
        billing: 'api-key',
        models: [{ model: 'gpt-5', displayName: 'GPT-5' }],
      }),
    );
    await writeFile(
      join(sessions, 'config.toml'),
      '[projects."/work/app"]\ntrust_level = "trusted"\n',
    );
    const host = createCodexHost({
      home,
      enabled: () => true,
      plan: {
        status: async () => ({ available: true, signedIn: false, pending: false, models: [] }),
        accessToken: async () => 'unused',
      },
      readOpenAIKey: async () => 'fixture-key',
      bureau: () => undefined,
    });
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
    const host = (status: { signedIn: boolean; planUse?: 'granted'; denied?: 'selection' }) =>
      createCodexHost({
        home,
        enabled: () => true,
        plan: {
          status: async () => ({ available: true, pending: false, models: [], ...status }),
          accessToken: async () => 'unused',
        },
        readOpenAIKey: async () => {
          keyReads.push('read');
          return 'fixture-key';
        },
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
