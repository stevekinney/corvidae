import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWithHangGuard } from '../../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';
import { ON_DEMAND_RECOVERY_DOCUMENT, recoverIntoHydratedClone } from './candidate-preflight.ts';
import { defaultRunner } from './process-runner.ts';
import { createScenarios } from './scenario.test-support.ts';

const scenarios = createScenarios();
scenarios.scenario(
  'the candidate install and checks share a fail-closed shell without workflow command paths',
  async () => {
    const scratch = join(process.cwd(), 'tmp/chef/chef-exact-sha-preflight');
    mkdirSync(scratch, { recursive: true });
    const directory = mkdtempSync(join(scratch, 'hosted-shell-'));
    try {
      const parsed = Bun.YAML.parse(
        readFileSync('.github/workflows/chef-candidate-preflight.yml', 'utf8'),
      ) as { jobs: { checks: { steps: { name?: string; run?: string }[] } } };
      const script = parsed.jobs.checks.steps.find(
        (step) => step.name === 'Install and check the candidate',
      )?.run;
      if (script === undefined) throw new Error('candidate shell step missing');
      const witness = join(directory, 'witness');
      const stub = `#!/bin/bash\nset -eu\nfor key in GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STATE GITHUB_STEP_SUMMARY BASH_ENV ENV; do\n  if [ -n "\${!key+x}" ]; then exit 91; fi\ndone\necho "$0 $*" >> "$WITNESS"\nif [ "\${FAIL_COMMAND:-}" = "$0 $*" ]; then exit 23; fi\n`;
      writeFileSync(join(directory, 'bun'), stub, { mode: 0o755 });
      writeFileSync(
        join(directory, 'bunx'),
        stub + 'if [[ "$*" == *--dry=json* ]]; then echo "{\\"tasks\\":[{}]}"; fi\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(directory, 'git'),
        '#!/bin/bash\ncase "$1" in rev-parse) echo "$CANDIDATE";; diff) if [[ "$*" == *"-z"* ]]; then printf "%s\\0" "$DIFF_PATH"; if [[ -n "$SECOND_DIFF_PATH" ]]; then printf "%s\\0" "$SECOND_DIFF_PATH"; fi; else echo "$DIFF_PATH"; if [[ -n "$SECOND_DIFF_PATH" ]]; then echo "$SECOND_DIFF_PATH"; fi; fi;; esac\n',
        { mode: 0o755 },
      );
      writeFileSync(join(directory, 'jq'), '#!/bin/bash\necho "$TASK_COUNT"\n', { mode: 0o755 });
      const run = async (
        options: { fail?: string; path?: string; secondPath?: string; tasks?: number } = {},
      ) => {
        writeFileSync(witness, '');
        const environment = rootScriptEnvironment();
        return runWithHangGuard(['bash', '-c', script], {
          cwd: directory,
          env: {
            ...environment,
            PATH: `${directory}:${environment['PATH']}`,
            CANDIDATE: 'a'.repeat(40),
            BASE: 'b'.repeat(40),
            TURBO_SCM_BASE: 'b'.repeat(40),
            TURBO_SCM_HEAD: 'a'.repeat(40),
            RUNNER_TEMP: directory,
            WITNESS: witness,
            DIFF_PATH: options.path ?? 'scripts/example.ts',
            SECOND_DIFF_PATH: options.secondPath ?? '',
            TASK_COUNT: String(options.tasks ?? 1),
            GITHUB_ENV: '/secret/env',
            GITHUB_PATH: '/secret/path',
            GITHUB_OUTPUT: '/secret/output',
            GITHUB_STATE: '/secret/state',
            GITHUB_STEP_SUMMARY: '/secret/summary',
            ...(options.fail === undefined ? {} : { FAIL_COMMAND: `${directory}/${options.fail}` }),
          },
        });
      };
      const success = await run();
      expect(success.exitCode).toBe(0);
      const witnessed = readFileSync(witness, 'utf8');
      expect(witnessed).toContain('install --frozen-lockfile');
      expect(witnessed).toContain('turbo run lint typecheck --affected --continue');
      expect(witnessed).toContain('run lint:root');
      expect(witnessed).toContain('run typecheck:root');
      const installFailure = await run({ fail: 'bun install --frozen-lockfile' });
      const lintFailure = await run({ fail: 'bun run lint:root' });
      const typeFailure = await run({ fail: 'bun run typecheck:root' });
      expect(installFailure.exitCode).not.toBe(0);
      expect(lintFailure.exitCode).not.toBe(0);
      expect(typeFailure.exitCode).not.toBe(0);

      const document = 'documentation/repository/runtime ownership.md';
      mkdirSync(join(directory, 'documentation/repository'), { recursive: true });
      writeFileSync(join(directory, document), '# Ownership\n');
      const format = `bunx prettier --check ./${document}`;
      const docsOnly = await run({ path: document, tasks: 0 });
      expect(docsOnly.exitCode).toBe(0);
      expect(readFileSync(witness, 'utf8')).toContain(format);
      const formatFailure = await run({ path: document, tasks: 0, fail: format });
      expect(formatFailure.exitCode).not.toBe(0);
      const unknownScope = await run({ path: 'unowned/source.ts', tasks: 0 });
      expect(unknownScope.exitCode).not.toBe(0);

      const workflowOnly = await run({ path: '.github/workflows/main.yml', tasks: 0 });
      expect(workflowOnly.exitCode).toBe(0);
      const workflowCommands = readFileSync(witness, 'utf8');
      expect(workflowCommands).toContain('run lint:root');
      expect(workflowCommands).toContain('run typecheck:root');
      const unrelatedGithubPath = await run({ path: '.github/unowned.ts', tasks: 0 });
      expect(unrelatedGithubPath.exitCode).not.toBe(0);
      const mixedWorkflow = await run({
        path: '.github/workflows/main.yml',
        secondPath: 'unowned/source.ts',
        tasks: 0,
      });
      expect(mixedWorkflow.exitCode).not.toBe(0);
      const workflowWithDocument = await run({
        path: '.github/workflows/main.yml',
        secondPath: document,
        tasks: 0,
      });
      expect(workflowWithDocument.exitCode).toBe(0);
      expect(readFileSync(witness, 'utf8')).toContain(format);
      const symlinkedDocument = 'documentation/repository/linked.md';
      symlinkSync('runtime ownership.md', join(directory, symlinkedDocument));
      const workflowWithSymlink = await run({
        path: '.github/workflows/main.yml',
        secondPath: symlinkedDocument,
        tasks: 0,
      });
      expect(workflowWithSymlink.exitCode).not.toBe(0);
      const oldRootWithUnowned = await run({
        path: 'scripts/example.ts',
        secondPath: 'unowned/source.ts',
        tasks: 0,
      });
      expect(oldRootWithUnowned.exitCode).toBe(0);

      const ledger = 'documentation/criteria-ledger/COR-3034.json';
      mkdirSync(join(directory, 'documentation/criteria-ledger'), { recursive: true });
      writeFileSync(join(directory, ledger), '{}\n');
      const docsWithLedger = await run({ path: document, secondPath: ledger, tasks: 0 });
      expect(docsWithLedger.exitCode).toBe(0);
      expect(readFileSync(witness, 'utf8')).toContain(
        `bunx prettier --check ./${document} ./${ledger}`,
      );
      const mixed = await run({
        path: document,
        secondPath: 'documentation/repository/config.json',
        tasks: 0,
      });
      expect(mixed.exitCode).not.toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

// COR-2939: tracked work moves into a separately hydrated clone and nothing else does.
scenarios.scenario(
  'recovers the tracked changes into a hydrated clone, leaving credentials, dependencies, ignored files and other worktrees behind',
  () => {
    const scratch = join(process.cwd(), 'tmp/chef/chef-exact-sha-preflight');
    mkdirSync(scratch, { recursive: true });
    const directory = mkdtempSync(join(scratch, 'recover-'));
    const identity = {
      GIT_AUTHOR_NAME: 'Chef',
      GIT_AUTHOR_EMAIL: 'chef@example.invalid',
      GIT_COMMITTER_NAME: 'Chef',
      GIT_COMMITTER_EMAIL: 'chef@example.invalid',
    };
    const git = (cwd: string, ...args: string[]): string => {
      const result = defaultRunner(['git', ...args], { cwd, env: identity });
      if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    try {
      const origin = join(directory, 'origin.git');
      const seed = join(directory, 'seed');
      mkdirSync(seed, { recursive: true });
      git(directory, 'init', '--bare', '-b', 'main', origin);
      git(seed, 'init', '-b', 'main');
      writeFileSync(join(seed, '.gitignore'), '.env*\nnode_modules/\n');
      for (const name of ['a.txt', 'b.txt']) writeFileSync(join(seed, name), `${name}\n`);
      git(seed, 'add', '.');
      git(seed, 'commit', '-m', 'base');
      git(seed, 'remote', 'add', 'origin', origin);
      git(seed, 'push', 'origin', 'main');
      const base = git(seed, 'rev-parse', 'HEAD');
      // The damaged checkout: a worktree with a commit, uncommitted tracked edits, a staged new
      // file, and the files a recovery must leave behind.
      const damaged = join(directory, 'damaged');
      git(seed, 'worktree', 'add', '-b', 'work', damaged, base);
      const other = join(directory, 'other');
      git(seed, 'worktree', 'add', '-b', 'neighbour', other, base);
      writeFileSync(join(damaged, 'a.txt'), 'a changed and committed\n');
      git(damaged, 'commit', '-am', 'change a');
      writeFileSync(join(damaged, 'b.txt'), 'b changed, uncommitted\n');
      writeFileSync(join(damaged, 'c.txt'), 'new tracked file\n');
      git(damaged, 'add', 'c.txt');
      writeFileSync(join(damaged, '.env.local'), 'SECRET=1\n');
      mkdirSync(join(damaged, 'node_modules'), { recursive: true });
      writeFileSync(join(damaged, 'node_modules', 'x.js'), 'x\n');
      writeFileSync(join(damaged, 'untracked.txt'), 'untracked\n');
      const neighbourBefore = [
        git(other, 'rev-parse', 'HEAD'),
        git(other, 'status', '--porcelain'),
        git(seed, 'worktree', 'list', '--porcelain'),
      ];
      const status = recoverIntoHydratedClone({
        runner: defaultRunner,
        worktree: damaged,
        remote: origin,
        base,
        branch: 'work-recovered',
        destination: join(directory, 'clone'),
      });
      const paths = status.map((line) => line.slice(3)).toSorted();
      expect(paths).toEqual(['a.txt', 'b.txt', 'c.txt']);
      expect(readFileSync(join(directory, 'clone', 'b.txt'), 'utf8')).toBe(
        'b changed, uncommitted\n',
      );
      const ignored = git(join(directory, 'clone'), 'status', '--porcelain', '--ignored');
      expect(ignored).not.toContain('.env');
      expect(ignored).not.toContain('node_modules');
      expect(
        git(join(directory, 'clone'), 'ls-files', '--others', '--ignored', '--exclude-standard'),
      ).toBe('');
      expect([
        git(other, 'rev-parse', 'HEAD'),
        git(other, 'status', '--porcelain'),
        git(seed, 'worktree', 'list', '--porcelain'),
      ]).toEqual(neighbourBefore);
      // The recovery steps are written down, naming the commands the function runs.
      const steps = readFileSync(ON_DEMAND_RECOVERY_DOCUMENT, 'utf8');
      for (const command of [
        'git clone --no-hardlinks',
        'git diff --binary --full-index',
        'git apply --index --binary',
      ])
        expect(steps).toContain(command);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

await scenarios.settled();
