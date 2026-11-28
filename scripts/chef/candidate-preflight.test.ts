import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { candidatePreflight } from './candidate-preflight.ts';
import type { Runner } from './process-runner.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const trusted = 'c'.repeat(40);
const request = 'd'.repeat(64);
const repository = 'owner/repository';
const binding = createHash('sha256')
  .update([repository, head, base, request, 'e'.repeat(40)].join(':'))
  .digest('hex');
const scratch = join(process.cwd(), 'tmp/chef/chef-exact-sha-preflight');
mkdirSync(scratch, { recursive: true });

function setup(
  options: {
    conclusion?: string;
    status?: string;
    wrong?: boolean;
    moved?: boolean;
    empty?: boolean;
    staleWorkflow?: boolean;
    divergent?: boolean;
  } = {},
) {
  const commands: string[][] = [];
  const state = mkdtempSync(join(scratch, 'preflight-test-'));
  let current = trusted;
  const runner: Runner = (command) => {
    commands.push(command);
    const joined = command.join(' ');
    let stdout = '';
    if (joined === 'git rev-parse HEAD') stdout = head;
    else if (command[0] === 'gh' && command[1] === 'api' && command[2]?.includes('/compare/'))
      stdout = JSON.stringify({
        merge_base_commit: {
          sha: command[2]?.includes(`${trusted}...`) ? (options.divergent ? base : trusted) : base,
        },
      });
    else if (command[1] === 'rev-parse' && command[2] === '--git-common-dir') stdout = state;
    else if (
      command[0] === 'gh' &&
      command[1] === 'api' &&
      command.at(-1)?.includes('/actions/workflows/')
    )
      stdout = JSON.stringify([
        {
          total_count: options.empty ? 0 : 1,
          workflow_runs: options.empty
            ? []
            : [
                {
                  display_title: `Chef preflight ${options.wrong ? '0'.repeat(64) : binding}`,
                  head_sha: trusted,
                  head_branch: 'main',
                  event: 'workflow_dispatch',
                  status: options.status ?? 'completed',
                  conclusion: options.conclusion ?? 'success',
                },
              ],
        },
      ]);
    else if (command[0] === 'gh' && command[1] === 'api' && command[2]?.includes('/contents/'))
      stdout = JSON.stringify({
        sha: options.staleWorkflow && command[2]?.endsWith(trusted) ? base : 'e'.repeat(40),
      });
    else if (command[0] === 'gh' && command[1] === 'api' && command[2] === `repos/${repository}`)
      stdout = JSON.stringify({ default_branch: 'main' });
    else if (command[0] === 'gh' && command[1] === 'api')
      stdout = JSON.stringify({
        object: { sha: command[2]?.endsWith('/main') ? current : options.moved ? base : head },
      });
    return { code: 0, stdout, stderr: '' };
  };
  return {
    commands,
    state,
    advance: () => {
      current = 'f'.repeat(40);
    },
    run: () =>
      candidatePreflight({
        root: process.cwd(),
        base,
        head,
        branch: 'candidate',
        repository,
        request,
        runner,
      }),
  };
}

describe('hosted candidate preflight', () => {
  test('trusted workflow binds its inputs, exact checkout, base and a nonempty plan', () => {
    const workflow = readFileSync('.github/workflows/chef-candidate-preflight.yml', 'utf8');
    expect(workflow).toContain('run-name: Chef preflight ${{ inputs.binding }}');
    expect(workflow).toContain(
      'git rev-parse "${GITHUB_SHA}:.github/workflows/chef-candidate-preflight.yml"',
    );
    expect(workflow).toContain('test "$(git rev-parse HEAD)" = "$CANDIDATE"');
    expect(workflow).toContain('git merge-base --is-ancestor "$BASE" "$CANDIDATE"');
    expect(workflow).toContain('No affected lint or type-check task was selected.');
    expect(workflow).toContain('test "$actual" = "$BINDING"');
  });
  test('reuses the exact successful trusted workflow without executing candidate code', () => {
    const fixture = setup();
    try {
      fixture.run();
      expect(fixture.commands.every((command) => command[0] === 'git' || command[0] === 'gh')).toBe(
        true,
      );
      expect(fixture.commands.some((command) => command.join(' ') === 'git rev-parse HEAD')).toBe(
        false,
      );
      expect(
        fixture.commands.filter((command) => command[0] === 'gh' && command[1] === 'workflow'),
      ).toHaveLength(0);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('rejects moved candidates, failed, pending, and mismatched receipts', () => {
    for (const options of [
      { moved: true },
      { conclusion: 'failure' },
      { status: 'in_progress' },
      { wrong: true },
    ]) {
      const fixture = setup(options);
      try {
        expect(fixture.run).toThrow();
      } finally {
        rmSync(fixture.state, { recursive: true, force: true });
      }
    }
  });
  test('dispatches once and never duplicates while the provider is pending', () => {
    const fixture = setup({ empty: true });
    try {
      expect(fixture.run).toThrow('dispatched');
      expect(fixture.run).toThrow('pending or unresolved');
      expect(
        fixture.commands.filter((command) => command[0] === 'gh' && command[1] === 'workflow'),
      ).toHaveLength(1);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('reuses the pinned trusted workflow after an unrelated main commit', () => {
    const fixture = setup();
    try {
      fixture.run();
      fixture.advance();
      fixture.run();
      expect(
        fixture.commands.some((command) => command.at(-1)?.includes(`/compare/${trusted}...`)),
      ).toBe(true);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('rejects an old run whose workflow changed or whose commit left the default branch', () => {
    for (const options of [{ staleWorkflow: true }, { divergent: true }]) {
      const fixture = setup(options);
      try {
        fixture.advance();
        expect(fixture.run).toThrow();
      } finally {
        rmSync(fixture.state, { recursive: true, force: true });
      }
    }
  });
});
