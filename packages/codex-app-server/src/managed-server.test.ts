import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';

import { removeManagedCodexProjects } from './managed-server.ts';

const MARKER = '# Managed by Interborough for its local Codex App Server.';
const OWED = 'interborough-daemon-restart-owed';
const PROJECTS = '[projects."/work/app"]\ntrust_level = "trusted"\n';

async function inHome(config: string, body: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'codex-home-'));
  try {
    await writeFile(join(home, 'config.toml'), config);
    await body(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const read = (home: string) => readFile(join(home, 'config.toml'), 'utf8');

test('removes the projects table from a marked file and records that a restart is owed', () =>
  inHome(
    `${MARKER}\napproval_policy = "on-request"\nanalytics.enabled = false\n\n${PROJECTS}`,
    async (home) => {
      await removeManagedCodexProjects(home);
      const written = await read(home);
      expect(written.startsWith(`${MARKER}\n`)).toBe(true);
      expect(parse(written)).toEqual({
        approval_policy: 'on-request',
        analytics: { enabled: false },
      });
      expect(existsSync(join(home, OWED))).toBe(true);
    },
  ));

test('treats a file holding only projects as managed', () =>
  inHome(PROJECTS, async (home) => {
    await removeManagedCodexProjects(home);
    expect(parse(await read(home))).toEqual({});
    expect(existsSync(join(home, OWED))).toBe(true);
  }));

test.each([
  ['a marked file without projects', `${MARKER}\napproval_policy = "on-request"\n`],
  ['another owner’s file', `model = "mine"\n\n${PROJECTS}`],
  ['another owner’s unreadable file', 'model = '],
])('does not write %s', (_name, config) =>
  inHome(config, async (home) => {
    const before = await stat(join(home, 'config.toml'));
    await removeManagedCodexProjects(home);
    expect(await read(home)).toBe(config);
    const after = await stat(join(home, 'config.toml'));
    expect(after.ino).toBe(before.ino);
    expect(existsSync(join(home, OWED))).toBe(false);
  }),
);

test('keeps the table when the owed restart cannot be recorded', () =>
  inHome(PROJECTS, async (home) => {
    await mkdir(join(home, OWED));
    expect(await rejectionOf(removeManagedCodexProjects(home))).toBeInstanceOf(Error);
    expect(await read(home)).toBe(PROJECTS);
  }));

test('has nothing to do in a home that does not exist', async () => {
  await removeManagedCodexProjects(join(tmpdir(), `codex-missing-${crypto.randomUUID()}`));
});
