import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWithHangGuard } from '../../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';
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
        '#!/bin/bash\ncase "$1" in rev-parse) echo "$CANDIDATE";; diff) echo scripts/example.ts;; esac\n',
        { mode: 0o755 },
      );
      writeFileSync(join(directory, 'jq'), '#!/bin/bash\necho 1\n', { mode: 0o755 });
      const run = async (fail?: string) => {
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
            GITHUB_ENV: '/secret/env',
            GITHUB_PATH: '/secret/path',
            GITHUB_OUTPUT: '/secret/output',
            GITHUB_STATE: '/secret/state',
            GITHUB_STEP_SUMMARY: '/secret/summary',
            ...(fail === undefined ? {} : { FAIL_COMMAND: `${directory}/bun ${fail}` }),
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
      const installFailure = await run('install --frozen-lockfile');
      const lintFailure = await run('run lint:root');
      const typeFailure = await run('run typecheck:root');
      expect(installFailure.exitCode).not.toBe(0);
      expect(lintFailure.exitCode).not.toBe(0);
      expect(typeFailure.exitCode).not.toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

await scenarios.settled();
