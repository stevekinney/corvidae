import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  applyDeliveryReceipt,
  designDeliveryReport,
  renderDesignDeliveryReport,
  run,
} from './design-delivery.ts';
import { designVerdictPath } from './design-verdict.ts';
import { defaultRunner } from './process-runner.ts';
import { createScenarios } from './scenario.test-support.ts';

const scenarios = createScenarios();

// One local candidate and one verified squash landing, against real Git.
scenarios.scenario(
  'reports a local candidate as ready and a squash landing as shipped, and refuses a stale head or an unrelated main revision',
  () => {
    const scratch = join(process.cwd(), 'tmp/chef/design-delivery');
    mkdirSync(scratch, { recursive: true });
    const directory = mkdtempSync(join(scratch, 'squash-'));
    const identity = {
      GIT_AUTHOR_NAME: 'Chef',
      GIT_AUTHOR_EMAIL: 'chef@example.invalid',
      GIT_COMMITTER_NAME: 'Chef',
      GIT_COMMITTER_EMAIL: 'chef@example.invalid',
    };
    const repository = join(directory, 'repository');
    const git = (...args: string[]): string => {
      const result = defaultRunner(['git', ...args], { cwd: repository, env: identity });
      if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const commitFile = (name: string, content: string, message: string): string => {
      writeFileSync(join(repository, name), content);
      git('add', name);
      git('commit', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    const approve = (state: string, head: string): void => {
      const path = designVerdictPath(state, head);
      mkdirSync(join(state, 'design-verdicts'), { recursive: true });
      writeFileSync(path, 'screen-1 | matches | \n');
    };
    try {
      mkdirSync(repository, { recursive: true });
      git('init', '-b', 'main');
      commitFile('base.txt', 'base\n', 'base');
      git('checkout', '-b', 'candidate');
      const head = commitFile('screen.txt', 'screen v1\n', 'screen');
      const state = join(directory, 'state');
      approve(state, head);
      const candidate = { ticket: 'COR-1', head };
      const neighbour = { ticket: 'COR-2', head: 'f'.repeat(40), blocker: 'waits on COR-9' };
      approve(state, neighbour.head);

      // Before delivery: approved, local, not shipped.
      const before = designDeliveryReport(state, [candidate, neighbour]);
      expect(before.shipped).toEqual([]);
      expect(before.ready.map((entry) => entry.head)).toEqual([head, neighbour.head]);

      // An unrelated commit lands on main first: it is reachable but is not the delivery.
      git('checkout', 'main');
      const unrelated = commitFile('other.txt', 'other\n', 'unrelated');
      git('merge', '--squash', 'candidate');
      git('commit', '-m', 'squash candidate');
      const squash = git('rev-parse', 'HEAD');
      const git2 = (args: string[]) => defaultRunner(['git', ...args], { cwd: repository });
      const apply = (ticket: string, head: string, mergeCommit: string) =>
        run([
          'apply',
          '--head',
          head,
          '--ticket',
          ticket,
          '--merge-commit',
          mergeCommit,
          '--state-directory',
          state,
          '--worktree',
          repository,
          '--ref',
          'main',
        ]);

      // Through the command: an unrelated main revision is refused and records nothing.
      expect(apply('COR-1', head, unrelated)).toMatchObject({ code: 1 });
      expect(apply('COR-1', head, unrelated).output).toContain('does not correspond');
      // A branch that moved after approval is a stale candidate: its approved head is not what
      // the squash delivered.
      git('checkout', 'candidate');
      const moved = commitFile('screen.txt', 'screen v2\n', 'screen again');
      approve(state, moved);
      expect(apply('COR-3', moved, squash).code).toBe(1);
      expect(designDeliveryReport(state, [candidate]).shipped).toEqual([]);

      // The squash commit is not a descendant of the candidate, yet it is the candidate delivered.
      const applied = apply('COR-1', head, squash);
      expect(applied).toEqual({ code: 0, output: `shipped: COR-1 ${head} as ${squash}` });
      const entry = applyDeliveryReceipt({
        stateDirectory: state,
        candidate,
        receipt: { mergeCommit: squash },
        git: git2,
        ref: 'main',
      });
      expect(entry).toMatchObject({ status: 'shipped', mainRevision: squash });

      const after = designDeliveryReport(state, [candidate, neighbour]);
      expect(after.shipped.map((one) => one.mainRevision)).toEqual([squash]);
      expect(after.ready.map((one) => [one.ticket, one.blocker])).toEqual([
        ['COR-2', 'waits on COR-9'],
      ]);
      expect(renderDesignDeliveryReport(after)).toContain(`COR-1: ${head} delivered as ${squash}`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

await scenarios.settled();
