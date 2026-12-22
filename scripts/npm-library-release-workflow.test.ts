import { expect, test } from 'bun:test';
import { z } from 'zod';

import { defaultRunner, type Runner } from './chef/process-runner.ts';
import { prepareReleaseCheck, verifyReleaseCheck } from './chef/release-check.ts';

const job = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  steps: z.array(
    z.object({
      id: z.string().optional(),
      env: z.record(z.string(), z.string()).optional(),
      'continue-on-error': z.unknown().optional(),
      if: z.string().optional(),
      run: z.string().optional(),
      uses: z.string().optional(),
      with: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

const { jobs } = z
  .object({
    jobs: z.object({
      'release-check': z.object({
        if: z.string(),
        uses: z.string(),
        permissions: z.record(z.string(), z.string()),
        with: z.record(z.string(), z.unknown()),
      }),
      package: job,
      'test-package': job,
      publish: job,
      verify: job,
    }),
  })
  .parse(
    Bun.YAML.parse(
      await Bun.file(
        new URL('../.github/workflows/cinder-npm-release.yml', import.meta.url),
      ).text(),
    ),
  );

test('publishes the original artifact only after isolated consumer tests pass', () => {
  const pack = jobs.package;
  const testPackage = jobs['test-package'];
  const upload = pack.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));

  expect(upload?.id).toBe('archive');
  expect(pack.outputs?.['artifact-id']).toBe('${{ steps.archive.outputs.artifact-id }}');

  for (const script of ['verify-agent-library-release.ts', 'verify-cinder-release.ts']) {
    expect(pack.steps.some((step) => step.run?.includes(script))).toBe(false);
    expect(testPackage.steps.some((step) => step.run?.includes(script))).toBe(true);
  }

  expect(testPackage.needs).toBe('package');
  expect(testPackage.permissions?.['id-token']).toBeUndefined();
  expect(jobs.publish.needs).toEqual(expect.arrayContaining(['package', 'test-package']));

  for (const consumer of [testPackage, jobs.publish, jobs.verify]) {
    const download = consumer.steps.find((step) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(download?.with?.['artifact-ids']).toBe('${{ needs.package.outputs.artifact-id }}');
    expect(download?.with?.['name']).toBeUndefined();
  }
});

const { on: trigger } = z
  .object({
    on: z.object({
      workflow_dispatch: z.object({
        inputs: z.record(
          z.string(),
          z.object({ options: z.array(z.string()).optional() }).passthrough(),
        ),
      }),
    }),
  })
  .parse(
    Bun.YAML.parse(
      await Bun.file(
        new URL('../.github/workflows/cinder-npm-release.yml', import.meta.url),
      ).text(),
    ),
  );

test('waits for the published tarball before installing it', () => {
  const script = jobs.verify.steps.find((step) => step.run?.includes('npm install'))?.run ?? '';
  const wait = script.indexOf(`jq -er '.tarball' registry-dist.json`);

  expect(wait).toBeGreaterThan(-1);
  expect(script.indexOf('%{http_code}')).toBeGreaterThan(wait);
  expect(script.indexOf('npm install')).toBeGreaterThan(script.indexOf('%{http_code}'));
});

test('waits for the attestations endpoint before installing, within the dist deadline', () => {
  const script = jobs.verify.steps.find((step) => step.run?.includes('npm install'))?.run ?? '';
  const endpoint = script.indexOf('https://registry.npmjs.org/-/npm/v1/attestations/');
  const loop = script.slice(endpoint, script.indexOf('npm install'));

  expect(endpoint).toBeGreaterThan(script.indexOf('npm view'));
  expect(script.indexOf('npm install')).toBeGreaterThan(endpoint);
  expect(script.slice(endpoint - 200, endpoint + 200)).toContain('${NPM_NAME/\\//%2f}@$VERSION');
  expect(loop).toContain('SECONDS >= deadline');
  expect(script.match(/deadline=/g)).toHaveLength(1);
  expect(loop).toContain('exit 1');
});

test('stays within the 25 inputs a workflow dispatch accepts', () => {
  expect(Object.keys(trigger.workflow_dispatch.inputs).length).toBeLessThanOrEqual(25);
});

test('releases Backchannel, its Svelte bindings, its MCP mount and the MCP issuer', () => {
  const inputs = trigger.workflow_dispatch.inputs;
  const packages = ['backchannel', 'backchannel-svelte', 'mcp', 'backchannel-mcp'];
  expect(inputs['package']?.options).toEqual(expect.arrayContaining(packages));

  // Each package is named by the input check, the packer's case and the consumer test's case.
  for (const step of [
    jobs.package.steps.find((candidate) => candidate.id === 'inputs'),
    jobs.package.steps.find((candidate) => candidate.run?.includes('pack-agent-library-release')),
    jobs['test-package'].steps.find((candidate) =>
      candidate.run?.includes('verify-agent-library-release'),
    ),
  ]) {
    for (const name of packages) expect(step?.run, name).toContain(name);
  }
});

test('releases Velveteen and the API Keys and Connected apps packages', () => {
  const inputs = trigger.workflow_dispatch.inputs;
  for (const version of ['backchannel-svelte-version', 'cinder-version', 'credentials-version']) {
    expect(Object.hasOwn(inputs, version), version).toBe(true);
  }
  const packages = ['velveteen', 'api-key-settings', 'connected-apps'];
  expect(inputs['package']?.options).toEqual(expect.arrayContaining(packages));

  const inputCheck = jobs.package.steps.find((candidate) => candidate.id === 'inputs');
  const packer = jobs.package.steps.find((candidate) =>
    candidate.run?.includes('pack-agent-library-release'),
  );
  const verifier = jobs['test-package'].steps.find((candidate) =>
    candidate.run?.includes('verify-agent-library-release'),
  );
  for (const step of [inputCheck, packer, verifier]) {
    for (const name of packages) expect(step?.run, name).toContain(name);
  }
  // The packer is told the Svelte bindings and Cinder releases the settings packages name.
  expect(packer?.run).toContain('--backchannel-svelte-version "$BACKCHANNEL_SVELTE_VERSION"');
  expect(packer?.run).toContain('--cinder-version "$CINDER_VERSION"');
  // The input check requires every version a settings tarball names.
  for (const requirement of [
    'Set backchannel-svelte-version',
    'Set cinder-version',
    'Set credentials-version',
    'Set backchannel-version',
  ]) {
    expect(inputCheck?.run, requirement).toContain(requirement);
  }
});

test('installs Bun unconditionally, since a package declares its own smoke runtime', () => {
  const setupBun = jobs.verify.steps.find((step) => step.uses?.startsWith('oven-sh/setup-bun@'));
  expect(setupBun).toBeDefined();
  expect(setupBun?.if).toBeUndefined();
});

const releaseWorkflow = Bun.YAML.parse(
  await Bun.file(new URL('../.github/workflows/release-check.yml', import.meta.url)).text(),
) as { on: Record<string, unknown>; jobs: Record<string, unknown> };
const serial = job.parse(releaseWorkflow.jobs['release-check']);

test('one protected dispatch pins the serial check and every package checkout to its SHA', () => {
  const check = jobs['release-check'];
  expect(check.if).toBe(
    "${{ inputs.publish && github.ref == 'refs/heads/main' && github.ref_protected }}",
  );
  expect(jobs.publish.if).toBe(check.if);
  expect(jobs.publish.needs).toContain('release-check');
  expect(check.uses).toBe('./.github/workflows/release-check.yml');
  expect(check.with).toEqual({ 'reuse-existing': true });
  expect(check.permissions['id-token']).toBeUndefined();
  expect(Object.keys(releaseWorkflow.on)).toContain('workflow_dispatch');
  expect(releaseWorkflow.on['workflow_call']).toMatchObject({
    outputs: { 'checked-sha': { value: '${{ jobs.release-check.outputs.checked-sha }}' } },
  });
  const resolve = job.parse(releaseWorkflow.jobs['resolve']);
  expect(serial.needs).toBe('resolve');
  expect(serial.outputs?.['checked-sha']).toBe('${{ steps.check.outputs.sha }}');
  const run = serial.steps.find((step) => step.id === 'check');
  expect(run?.['continue-on-error']).toBeUndefined();
  expect(run?.run).toContain('bun run release:check\n');
  for (const consumer of [
    resolve,
    serial,
    jobs.package,
    jobs['test-package'],
    jobs.publish,
    jobs.verify,
  ]) {
    const checkout = consumer.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe('${{ github.sha }}');
  }
});

test('the publish job requires release evidence for its own commit before npm can run', () => {
  const steps = jobs.publish.steps;
  const publish = steps.findIndex((step) => step.run?.includes('npm publish '));
  expect(publish).toBeGreaterThan(2);
  expect(steps[publish - 3]?.run).toBe(
    'bun nightly-gate/scripts/chef/release-check.ts "$GITHUB_REPOSITORY" "$GITHUB_SHA"',
  );
  expect(steps[publish - 3]?.if).toBeUndefined();
  expect(steps[publish - 3]?.env?.['INLINE_RELEASE_SHA']).toBe(
    '${{ needs.release-check.outputs.checked-sha }}',
  );
  expect(steps[publish - 3]?.['continue-on-error']).toBeUndefined();
  expect(steps[publish]?.if).toBeUndefined();
});

const source = 'a'.repeat(40);
const success = {
  id: 24,
  path: '.github/workflows/release-check.yml',
  head_sha: source,
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
};

function github(runs: unknown[], current: unknown = success): Runner {
  return (command) => {
    const path = command[2];
    const listing =
      path ===
      `repos/owner/project/actions/workflows/release-check.yml/runs?head_sha=${source}&event=workflow_dispatch&per_page=1`;
    if (!listing && path !== 'repos/owner/project/actions/runs/24')
      throw new Error('Unexpected request');
    return {
      code: 0,
      stderr: '',
      stdout: JSON.stringify(listing ? { total_count: runs.length, workflow_runs: runs } : current),
    };
  };
}

test('only a successful release check on the publication SHA permits publishing', () => {
  expect(verifyReleaseCheck('owner/project', source, github([success]))).toContain(source);
  expect(() => verifyReleaseCheck('owner/project', source, github([]))).toThrow('No release check');
  expect(() =>
    verifyReleaseCheck('owner/project', source, () => ({ code: 1, stdout: '', stderr: '' })),
  ).toThrow('Could not read');
});

test('the serial step emits evidence only after the suite succeeds on the dispatch commit', () => {
  const step = serial.steps.find((item) => item.id === 'check');
  if (!step?.run) throw new Error('Missing serial check');
  const script = `GITHUB_OUTPUT="$(mktemp)"
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
git() { echo "$CHECKOUT"; }
bun() { test "$*" = "run release:check" && test "$RESULT" = success; }
${step.run}`;
  for (const [checkout, result, expected] of [
    [source, 'success', true],
    [source, 'failure', false],
    ['b'.repeat(40), 'success', false],
  ] as const) {
    const run = defaultRunner(['bash', '-eo', 'pipefail', '-c', script], {
      env: { CHECKOUT: checkout, RESULT: result, GITHUB_SHA: source },
    });
    expect(run.code === 0).toBe(expected);
    expect(run.stdout.trim()).toBe(expected ? `sha=${source}` : '');
  }
});

test('an advancing main cannot change the SHA chosen for a new check or its proof', () => {
  const later = 'b'.repeat(40);
  expect(prepareReleaseCheck('owner/project', source, github([]))).toBe('inline');
  expect(verifyReleaseCheck('owner/project', source, github([]), source)).toContain(source);
  expect(() => verifyReleaseCheck('owner/project', source, github([]), later)).toThrow();
  expect(() =>
    verifyReleaseCheck('owner/project', source, github([{ ...success, head_sha: later }]), source),
  ).toThrow();
});

test('reuses a standalone success and joins an existing dispatch before checking it again', () => {
  expect(prepareReleaseCheck('owner/project', source, github([success]))).toBe('standalone');
  const pending = { ...success, status: 'in_progress', conclusion: null };
  let watched = false;
  const runner: Runner = (command) => {
    if (command[1] === 'run') {
      expect(command.slice(0, 6)).toEqual(['gh', 'run', 'watch', '24', '--repo', 'owner/project']);
      expect(command).toContain('--exit-status');
      watched = true;
      return { code: 0, stdout: '', stderr: '' };
    }
    const run = watched ? success : pending;
    return github([run], run)(command);
  };
  expect(prepareReleaseCheck('owner/project', source, runner)).toBe('standalone');
  expect(watched).toBe(true);
});

test('a failed watch or a superseding failed attempt blocks reuse', () => {
  const pending = { ...success, status: 'queued', conclusion: null };
  for (const code of [0, 1]) {
    let watched = false;
    const runner: Runner = (command) => {
      if (command[1] === 'run') {
        watched = true;
        return { code, stdout: '', stderr: '' };
      }
      const run = watched ? { ...success, conclusion: 'failure' } : pending;
      return github([run], run)(command);
    };
    expect(() => prepareReleaseCheck('owner/project', source, runner)).toThrow(
      code === 0 ? 'failure' : 'Could not confirm',
    );
  }
});

test('a newer failed attempt or an unreadable listing cannot be hidden by inline evidence', () => {
  const failed = { ...success, conclusion: 'failure' };
  expect(() => prepareReleaseCheck('owner/project', source, github([failed], failed))).toThrow();
  expect(() =>
    verifyReleaseCheck('owner/project', source, github([success], failed), source),
  ).toThrow();
  for (const stdout of [
    '{}',
    '{"workflow_runs":[null]}',
    '{"workflow_runs":{} }',
    '{"total_count":1,"workflow_runs":[]}',
  ]) {
    const malformed: Runner = () => ({ code: 0, stdout, stderr: '' });
    expect(() => prepareReleaseCheck('owner/project', source, malformed)).toThrow();
    expect(() => verifyReleaseCheck('owner/project', source, malformed, source)).toThrow();
  }
});

test.each([
  { head_sha: 'b'.repeat(40) },
  { path: '.github/workflows/main.yml' },
  { event: 'push' },
  { status: 'queued', conclusion: null },
  { status: 'in_progress', conclusion: null },
  { conclusion: 'cancelled' },
  { conclusion: 'failure' },
  { conclusion: 'skipped' },
])('refuses conflicting evidence even with an older success or stale listing %j', (change) => {
  const invalid = { ...success, ...change };
  expect(() => verifyReleaseCheck('owner/project', source, github([invalid, success]))).toThrow(
    'Release check',
  );
  expect(() => verifyReleaseCheck('owner/project', source, github([success], invalid))).toThrow(
    'Release check',
  );
});
