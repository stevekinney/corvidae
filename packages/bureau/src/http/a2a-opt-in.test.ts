/**
 * COR-3664 — which agents may be shared over A2A, and when one has stopped being shared. A Codex
 * agent never is: the setting refuses it, and an entry stored for one is not served.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { agentFileDirectory } from '../sources/agent-file-directory.ts';
import { answering, message, PUBLIC_URL, send } from './a2a-mount.test-support.ts';
import { isWithdrawnFromA2A } from './a2a-opt-in.ts';
import {
  type OpenedBureau,
  openBureau,
  rpc,
} from './management/management-fixtures.test-support.ts';

const CODEX = [
  '---',
  'model: codex/gpt-5',
  'codex:',
  '  workingDirectory: /tmp',
  '---',
  'Work.',
  '',
];
const ordinary = (a2a: boolean) => [
  '---',
  'model: anthropic/claude-opus-5-5',
  `a2a: ${a2a}`,
  '---',
  'Work.',
  '',
];
const BROKEN = [
  '---',
  'model: anthropic/claude-opus-5-5',
  'a2a: true',
  'tools: [missing-tool]',
  '---',
  'Work.',
  '',
];
const BROKEN_UNSHARED = BROKEN.map((line) => (line === 'a2a: true' ? 'a2a: false' : line));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function openWithFiles(files: Readonly<Record<string, readonly string[]>>) {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-opt-in-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const put = (id: string, lines: readonly string[]) =>
    writeFile(join(directory, `${id}.md`), lines.join('\n'));
  for (const [id, lines] of Object.entries(files)) await put(id, lines);
  const opened = await openBureau({
    generate: answering('done'),
    a2aAgents: ['default'],
    handlerOptions: { publicUrl: PUBLIC_URL },
    bureauOptions: {
      models: { generate: () => answering('done') },
      agentSource: agentFileDirectory(directory, { watch: false }),
      codexFileAgent: () => ({
        code: 'needs-setup',
        message: 'Codex is not set up in this test.',
      }),
    },
  });
  cleanups.push(() => opened.dispose());
  const { bureau } = opened;
  return {
    ...opened,
    withdrawn: (id: string) => isWithdrawnFromA2A(bureau, id, ['default']),
    put: async (id: string, lines: readonly string[]) => {
      await put(id, lines);
      await bureau.agents.refresh();
    },
    remove: async (id: string) => {
      await rm(join(directory, `${id}.md`));
      await bureau.agents.refresh();
    },
    share: async (patch: Record<string, unknown>) => {
      const { revision } = await bureau.settings.get();
      return bureau.settings.update(patch, { expectedRevision: revision });
    },
  };
}

/** Whether the directory card and `bureau.agents.definitions.list` each say `id` is shared. */
async function listedAsShared(opened: OpenedBureau, id: string): Promise<readonly boolean[]> {
  const card = await opened.handler(
    new Request('http://localhost/a2a/.well-known/agent-card.json'),
  );
  const { agents } = (await card.json()) as { agents: { name: string }[] };
  const answered = await rpc(
    opened.handler,
    'bureau.agents.definitions.list',
    {},
    'agents-reader-key',
  );
  const definitions = (answered.result?.['agents'] ?? []) as { id: string; a2a: boolean }[];
  const definition = definitions.find((agent) => agent.id === id);
  expect(definition).toBeDefined();
  return [agents.some((agent) => agent.name === id), definition!.a2a];
}

describe('sharing a Codex agent', () => {
  it('is refused, and changes nothing', async () => {
    const { bureau, share } = await openWithFiles({ coder: CODEX, writer: ordinary(false) });

    const refused = await share({ 'a2a.agents': { coder: true, writer: true } });

    expect(refused).toMatchObject({
      outcome: 'rejected',
      reason: 'invalid-value',
      keys: ['a2a.agents'],
      message: "a2a.agents: Codex agents can't answer remote calls.",
    });
    const { values } = await bureau.settings.get();
    expect(values['a2a.agents']).toBeUndefined();
    expect(await share({ 'a2a.agents': { coder: false, writer: true } })).toMatchObject({
      outcome: 'applied',
    });
  });

  it('is not served once a shared agent runs on Codex, and holds up no other save', async () => {
    const opened = await openWithFiles({ writer: ordinary(false) });
    await opened.share({ 'a2a.agents': { writer: true } });
    expect(await listedAsShared(opened, 'writer')).toEqual([true, true]);

    await opened.put('writer', CODEX);

    expect(await listedAsShared(opened, 'writer')).toEqual([false, false]);
    const refused = await send(opened, 'writer', { message: message('hi') });
    expect(refused.status).toBe(404);
    expect(await opened.share({ 'a2a.agents': { writer: true, default: false } })).toMatchObject({
      outcome: 'applied',
    });
    expect(await opened.share({ 'runs.spendThresholdUsd': 5 })).toMatchObject({
      outcome: 'applied',
    });
  });
});

describe('an agent has stopped being shared', () => {
  it('once the setting or its own file withdraws it, or it is deleted', async () => {
    const { bureau, withdrawn, share, put, remove } = await openWithFiles({
      writer: ordinary(true),
      other: ordinary(false),
    });
    expect(await withdrawn('writer')).toBe(false);
    expect(await withdrawn('default')).toBe(false);
    expect(await withdrawn('other')).toBe(true);
    expect(bureau.agents.list().map(({ state }) => state)).toEqual(['ready', 'ready', 'ready']);

    await share({ 'a2a.agents': { writer: false, default: false, other: true } });
    expect(await withdrawn('writer')).toBe(true);
    expect(await withdrawn('default')).toBe(true);
    expect(await withdrawn('other')).toBe(false);

    await share({ 'a2a.agents': null });
    await put('writer', ordinary(false));
    expect(await withdrawn('writer')).toBe(true);
    await put('writer', ordinary(true));
    expect(await withdrawn('writer')).toBe(false);
    await remove('writer');
    expect(await withdrawn('writer')).toBe(true);
  });

  it('once it runs on Codex', async () => {
    const { withdrawn, share, put } = await openWithFiles({ writer: ordinary(false) });
    await share({ 'a2a.agents': { writer: true } });
    expect(await withdrawn('writer')).toBe(false);
    await put('writer', CODEX);
    expect(await withdrawn('writer')).toBe(true);
  });

  it('not while it is disabled, or its file names a tool it cannot have', async () => {
    const { bureau, withdrawn, put } = await openWithFiles({ writer: ordinary(true) });
    await bureau.agents.disable('writer', { disabledBy: 'owner' });
    expect(await withdrawn('writer')).toBe(false);
    await bureau.agents.enable('writer');

    await put('writer', BROKEN);
    expect(bureau.agents.list().find(({ id }) => id === 'writer')?.state).toBe('invalid');
    expect(await withdrawn('writer')).toBe(false);
    await put('writer', BROKEN_UNSHARED);
    expect(await withdrawn('writer')).toBe(true);
  });
});
