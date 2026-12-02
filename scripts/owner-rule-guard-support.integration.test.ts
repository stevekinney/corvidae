/**
 * The allowlist ratchet's baseline. A branch that fell behind `main` must be judged against the
 * `main` it was built on (the merge base), never the tip of `origin/main`: when `main` later removes
 * an entry, a branch that never touched the allowlist would otherwise read as having raised it.
 *
 * Every scenario runs at module scope, as the process-spawn guard requires, in one throwaway
 * repository whose `origin/main` is a local ref; the tests assert on what each state recorded.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import {
  allowlistRaises,
  baselineAllowlist,
  ratchetBase,
  renamesSinceBase,
} from './owner-rule-guard-support.ts';

const allowlistPath = 'scripts/allowlist.json';

const root = await mkdtemp(join(tmpdir(), 'ratchet-baseline-'));
afterAll(() => rm(root, { recursive: true, force: true }));

async function git(...args: string[]): Promise<string> {
  const completed = await runWithHangGuard(
    ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args],
    { cwd: root },
  );
  if (completed.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${completed.stderr.toString()}`);
  }
  return completed.stdout.toString().trim();
}

const writeAllowlist = (allowlist: Record<string, number>) =>
  Bun.write(join(root, allowlistPath), JSON.stringify(allowlist));

async function commit(message: string) {
  await git('add', '-A');
  await git('commit', '--quiet', '-m', message);
  return git('rev-parse', 'HEAD');
}

/** What a guard run in the current state of the repository reports. */
async function judged() {
  const current = (await Bun.file(join(root, allowlistPath)).json()) as Record<string, number>;
  const baseline = baselineAllowlist(allowlistPath, root);
  return { baseline, raises: allowlistRaises(current, baseline), base: ratchetBase(root) };
}

await git('init', '--quiet', '--initial-branch=main');
await Bun.write(join(root, 'scripts/a.ts'), 'export const a = 1;\n');
await writeAllowlist({ 'scripts/a.ts': 1 });
const forkPoint = await commit('main has an allowlist entry');

// The branch forks here; `main` then removes the entry and the branch carries on.
await git('branch', 'feature');
await writeAllowlist({});
const removed = await commit('main removes the entry');
await git('update-ref', 'refs/remotes/origin/main', removed);

await git('checkout', '--quiet', 'feature');
await Bun.write(join(root, 'unrelated.txt'), 'the branch works on something else\n');
await commit('the branch never touches the allowlist');
const behindMain = await judged();

await writeAllowlist({ 'scripts/a.ts': 2 });
const raisedOnBranch = await judged();
await git('checkout', '--quiet', '--', allowlistPath);

await writeAllowlist({ 'scripts/a.ts': 1, 'scripts/b.ts': 1 });
const newEntryOnBranch = await judged();
await git('checkout', '--quiet', '--', allowlistPath);

await git('mv', 'scripts/a.ts', 'scripts/renamed.ts');
await writeAllowlist({ 'scripts/renamed.ts': 1 });
await commit('the branch renames the file and its entry');
const renamedOnBranch = await judged();
const renames = renamesSinceBase(root);

await git('checkout', '--quiet', 'main');
await writeAllowlist({ 'scripts/a.ts': 1 });
const raisedOnMain = await judged();
await git('checkout', '--quiet', '--', allowlistPath);
const cleanOnMain = await judged();

await git('update-ref', '-d', 'refs/remotes/origin/main');
const withoutOrigin = await judged();

describe('the ratchet baseline', () => {
  test('is the merge base of HEAD and origin/main, not the tip of origin/main', () => {
    expect(behindMain.base).toBe(forkPoint);
    expect(behindMain.baseline).toEqual({ 'scripts/a.ts': 1 });
  });

  test('passes a branch that fell behind after main removed an entry', () => {
    expect(behindMain.raises).toEqual([]);
  });

  test('still refuses an entry the branch raised above its merge base', () => {
    expect(raisedOnBranch.raises).toEqual([
      expect.stringMatching(/scripts\/a\.ts - the allowlist now allows 2 where .*allows 1:/),
    ]);
    expect(newEntryOnBranch.raises).toEqual([
      expect.stringContaining('scripts/b.ts - the allowlist now allows 1 where'),
    ]);
  });

  test('names the merge base in its message, never the tip of origin/main', () => {
    expect(raisedOnBranch.raises[0]).toContain('the merge base with origin/main allows');
    expect(raisedOnBranch.raises[0]).not.toContain('where origin/main allows');
  });

  test('follows a rename the branch made since its merge base', () => {
    expect(renames.get('scripts/a.ts')).toBe('scripts/renamed.ts');
    expect(renamedOnBranch.baseline).toEqual({ 'scripts/renamed.ts': 1 });
    expect(renamedOnBranch.raises).toEqual([]);
  });

  test('on main itself the merge base is HEAD, so a raise is still refused', () => {
    expect(cleanOnMain.base).toBe(removed);
    expect(cleanOnMain.baseline).toEqual({});
    expect(cleanOnMain.raises).toEqual([]);
    expect(raisedOnMain.raises).toEqual([
      expect.stringContaining('scripts/a.ts - the allowlist now allows 1 where'),
    ]);
  });

  test('compares nothing when there is no origin/main', () => {
    expect(withoutOrigin.base).toBeNull();
    expect(withoutOrigin.baseline).toBeNull();
    expect(withoutOrigin.raises).toEqual([]);
  });
});
