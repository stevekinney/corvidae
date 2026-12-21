import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWithHangGuard } from '../../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';

import { REPOSITORY_ROOT, repositoryContext } from './evidence-plan.ts';
import { defaultRunner, type Runner } from './process-runner.ts';
import { createScenarios } from './scenario.test-support.ts';
import type { TargetedDependencies } from './targeted-inputs.ts';
import { currentBranchRef, run } from './targeted-run.ts';

// The real repository's file tree and import graph, as the evidence plan reads them (it runs git).
function dispatchFor(changed: string[]) {
  const runner: Runner = (command) => ({
    code: 0,
    stdout:
      command[1] === 'rev-parse'
        ? 'chef/x\n'
        : command[1] === 'merge-base'
          ? `${'a'.repeat(40)}\n`
          : command.includes('--name-status')
            ? ''
            : command.includes('-z')
              ? `${changed.join('\0')}\0`
              : `${changed.join('\n')}\n`,
    stderr: '',
  });
  const dependencies: TargetedDependencies = {
    runner,
    exists: (path) => existsSync(join(REPOSITORY_ROOT, path)),
    knownSlugs: () => new Set(),
    context: (slugs) => repositoryContext(REPOSITORY_ROOT, slugs),
  };
  return JSON.parse(run(['--dry-run', '--json'], dependencies).output);
}

const groom = dispatchFor(['scripts/groom/groom.ts']);

describe('a plan reaching scripts/groom', () => {
  test('dispatches targeted-checks.yml, not main.yml, with its own unit lane', () => {
    expect(groom.command.slice(0, 4)).toEqual(['gh', 'workflow', 'run', 'targeted-checks.yml']);
    expect(groom.requiresFullRun).toBe(false);
    expect(groom.inputs.unitLanes.map((lane: { workspace: string }) => lane.workspace)).toContain(
      'scripts/groom',
    );
  });
});

const scenarios = createScenarios();
scenarios.scenario(
  'trusted invocation reads the candidate fixture manifest without loading its env file',
  async () => {
    const scratch = join(REPOSITORY_ROOT, 'tmp/chef/chef-exact-sha-preflight');
    mkdirSync(scratch, { recursive: true });
    const directory = mkdtempSync(join(scratch, 'candidate-env-'));
    try {
      const candidate = join(directory, 'candidate');
      const tools = join(directory, 'tools');
      const witness = join(directory, 'witness');
      mkdirSync(join(candidate, 'applications/interborough/tests/e2e'), { recursive: true });
      mkdirSync(join(candidate, 'components/examples/browser/.playwright'), { recursive: true });
      mkdirSync(tools);
      writeFileSync(join(candidate, '.env'), 'CHEF_CANDIDATE_ENV_SENTINEL=loaded\n');
      writeFileSync(join(candidate, 'applications/interborough/tests/e2e/example.spec.ts'), '');
      writeFileSync(
        join(candidate, 'components/examples/browser/.playwright/manifest.json'),
        JSON.stringify({
          digest: 'candidate-manifest',
          entries: [
            { name: 'Candidate only', slug: 'candidate-only', route: '/page/candidate-only' },
          ],
        }),
      );
      writeFileSync(
        join(tools, 'git'),
        '#!/bin/bash\nprintf "%s|%s|%s\\n" "$PWD" "${CHEF_CANDIDATE_ENV_SENTINEL-unset}" "$*" >> "$WITNESS"\n',
        { mode: 0o755 },
      );
      const environment = rootScriptEnvironment();
      const result = await runWithHangGuard(
        [
          process.execPath,
          '--no-env-file',
          'scripts/chef/targeted-run.ts',
          '--worktree',
          candidate,
          '--ref',
          'chef/example',
          '--e2e-spec',
          'tests/e2e/example.spec.ts',
          '--fixture-components',
          'candidate-only',
          '--dry-run',
          '--json',
        ],
        {
          cwd: REPOSITORY_ROOT,
          env: { ...environment, PATH: `${tools}:${environment['PATH']}`, WITNESS: witness },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString()).inputs.fixtureComponents).toEqual([
        'candidate-only',
      ]);
      const calls = readFileSync(witness, 'utf8');
      expect(calls).toContain(`${candidate}|unset|diff`);
      expect(calls).not.toContain('|loaded|');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

// COR-2873: a worker's local branch may track, or be pushed as, a differently named remote branch.
async function branchRefIn(configure: boolean): Promise<string> {
  const scratch = join(REPOSITORY_ROOT, 'tmp/chef/chef-exact-sha-preflight');
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(join(scratch, 'branch-ref-'));
  try {
    const git = async (...args: string[]) => {
      const result = await runWithHangGuard(['git', ...args], { cwd: directory });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    await git('init', '-q', '-b', 'worktree-local');
    await git('config', 'user.email', 'a@b.c');
    await git('config', 'user.name', 'x');
    await git('commit', '-q', '--allow-empty', '-m', 'one');
    if (configure) {
      await git('config', 'branch.worktree-local.remote', 'origin');
      await git('config', 'branch.worktree-local.merge', 'refs/heads/pushed/name');
    }
    return currentBranchRef((command) => defaultRunner(command, { cwd: directory }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const trackedRef = await branchRefIn(true);
const untrackedRef = await branchRefIn(false);

describe('the ref a run takes from the current branch', () => {
  test('is the remote branch name the local branch tracks', () => {
    expect(trackedRef).toBe('pushed/name');
  });

  test('is the local name when the branch has no upstream', () => {
    expect(untrackedRef).toBe('worktree-local');
  });
});

await scenarios.settled();
