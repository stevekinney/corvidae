import { expect, test } from 'bun:test';
import { z } from 'zod';

import { releaseEntries } from './agent-library-release-entries.ts';
import type { Runner } from './chef/process-runner.ts';
import {
  prepareReleaseCheck,
  selectReleaseSource,
  verifyReleaseCheck,
} from './chef/release-check.ts';

const job = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  env: z.record(z.string(), z.string()).optional(),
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
      source: job,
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

  expect(testPackage.needs).toEqual(['source', 'package']);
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

/** The names a step's `case "$PACKAGE"` branches on. */
function caseNames(script: string | undefined): Set<string> {
  const patterns = [...(script ?? '').matchAll(/^\s*([a-z][a-z0-9|-]*)\)/gm)];
  return new Set(patterns.flatMap(([, names]) => names?.split('|') ?? []));
}

test('every package a release can name is checked, packed and tested by its own branch', () => {
  const options = trigger.workflow_dispatch.inputs['package']?.options ?? [];
  const step = (jobName: 'package' | 'test-package', script: string) =>
    jobs[jobName].steps.find((candidate) => candidate.run?.includes(script))?.run;
  const inputs = caseNames(jobs.package.steps.find(({ id }) => id === 'inputs')?.run);
  const packed = caseNames(step('package', 'pack-agent-library-release'));
  const tested = caseNames(step('test-package', 'verify-agent-library-release'));

  // A `case` with no branch for a package does nothing and succeeds.
  expect(options.filter((name) => !inputs.has(name) || !packed.has(name))).toEqual([]);
  const libraries = Object.keys(releaseEntries);
  expect(libraries.filter((name) => !options.includes(name) || !tested.has(name))).toEqual([]);
});

test('a package with nothing to import has its own check after publishing', async () => {
  const smoke = jobs.verify.steps.find((step) => step.run?.includes('registry-smoke-specifier'));
  const options = trigger.workflow_dispatch.inputs['package']?.options ?? [];
  const commands: string[] = [];
  for await (const path of new Bun.Glob('applications/*/package.json').scan(
    new URL('..', import.meta.url).pathname,
  )) {
    const manifest = z
      .object({ name: z.string(), exports: z.unknown().optional() })
      .parse(await Bun.file(new URL(`../${path}`, import.meta.url)).json());
    const released = options.includes(manifest.name.replace('@lostgradient/', ''));
    if (released && manifest.exports === undefined) commands.push(manifest.name);
  }
  expect(commands).not.toBeEmpty();
  for (const name of commands) expect(smoke?.run).toContain(`"$NPM_NAME" == '${name}'`);
});

test('every dependency version the packer reads is an input the workflow passes to it', async () => {
  const source = await Bun.file(new URL('pack-agent-library-release.ts', import.meta.url)).text();
  const flags = [...source.matchAll(/^ {4}'([a-z0-9-]+-version)': \{ type/gm)].map(
    ([, flag]) => flag ?? '',
  );
  const command = jobs.package.steps
    .find((candidate) => candidate.run?.includes('pack-agent-library-release'))
    ?.run?.split('\n')
    .find((line) => line.includes('pack-agent-library-release'));
  expect(flags.length).toBeGreaterThan(0);
  for (const flag of flags) {
    const variable = flag.toUpperCase().replaceAll('-', '_');
    expect(command).toContain(`--${flag} "$${variable}"`);
    expect(jobs.package.env?.[variable]).toBe(`\${{ inputs.${flag} }}`);
    expect(Object.hasOwn(trigger.workflow_dispatch.inputs, flag), flag).toBe(true);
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

test('the protected workflow checks the selected source with trusted dispatch scripts', () => {
  const check = jobs['release-check'];
  expect(check.if).toBe(
    "${{ inputs.publish && github.ref == 'refs/heads/main' && github.ref_protected }}",
  );
  expect(jobs.publish.if).toBe(check.if);
  expect(jobs.publish.needs).toContain('release-check');
  expect(check.uses).toBe('./.github/workflows/release-check.yml');
  expect(check.with).toEqual({
    'reuse-existing': true,
    'source-sha': '${{ needs.source.outputs.sha }}',
  });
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
  for (const consumer of [resolve, serial, jobs.publish]) {
    const checkout = consumer.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe('${{ github.sha }}');
  }
});

test('the publish job requires release evidence for its own commit before npm can run', () => {
  const steps = jobs.publish.steps;
  const publish = steps.findIndex((step) => step.run?.includes('npm publish '));
  expect(publish).toBeGreaterThan(2);
  expect(steps[publish - 3]?.run).toBe(
    'bun nightly-gate/scripts/chef/release-check.ts "$GITHUB_REPOSITORY" "$RELEASE_SOURCE"',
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
  head_branch: 'main',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
};

function github(runs: unknown[], current: unknown = success): Runner {
  return (command) => {
    const path = command[2];
    const listing =
      path ===
      `repos/owner/project/actions/workflows/release-check.yml/runs?branch=main&head_sha=${source}&event=workflow_dispatch&per_page=1`;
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
  const runner: Runner = (command, options) => {
    if (command[0] === 'bun') {
      expect(command).toEqual(['bun', 'scripts/chef/wait-run.ts', '24']);
      expect(options?.env?.['GH_REPO']).toBe('owner/project');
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
      if (command[0] === 'bun') {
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
  { head_branch: 'feature' },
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

const head = 'c'.repeat(40);
const previous = 'b'.repeat(40);
function history(runs: (typeof success)[]): Runner {
  return (command) => {
    if (command[0] === 'git') {
      expect(command).toEqual(['git', 'rev-list', '--first-parent', head]);
      return { code: 0, stdout: [head, previous, source].join('\n'), stderr: '' };
    }
    if (command[2]?.includes('branch=main&event=workflow_dispatch&per_page=100&page=1')) {
      return {
        code: 0,
        stdout: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
        stderr: '',
      };
    }
    const path = command[2] ?? '';
    const latest = runs.find((run) => path.includes('head_sha=' + run.head_sha));
    if (latest) return { code: 0, stdout: JSON.stringify({ workflow_runs: [latest] }), stderr: '' };
    const current = runs.find((run) => path.endsWith('/runs/' + run.id));
    if (!current) throw new Error('Unexpected request');
    return { code: 0, stdout: JSON.stringify(current), stderr: '' };
  };
}

test('chooses the newest checked first-parent commit and ignores invalidated successes', () => {
  const runner = history([
    { ...success, id: 29, head_sha: head, status: 'in_progress', conclusion: '' },
    { ...success, id: 28, head_sha: previous, conclusion: 'failure' },
    { ...success, id: 27, head_sha: previous },
    { ...success, id: 26, head_sha: 'd'.repeat(40) },
    success,
  ]);
  expect(selectReleaseSource('owner/project', head, '', runner)).toBe(source);
  expect(selectReleaseSource('owner/project', head, source, runner)).toBe(source);
  expect(() => selectReleaseSource('owner/project', head, 'd'.repeat(40), runner)).toThrow('main');
  expect(() => selectReleaseSource('owner/project', head, previous, runner)).toThrow('failure');
  expect(() => selectReleaseSource('owner/project', head, '', history([]))).toThrow('green');
});

test('a later dispatch on an older commit cannot displace a newer green commit', () => {
  const runner = history([success, { ...success, id: 20, head_sha: previous }]);
  expect(selectReleaseSource('owner/project', head, '', runner)).toBe(previous);
});

test('the same selected revision supplies packing, consumer testing and registry verification', () => {
  const selected = '${{ needs.source.outputs.sha }}';
  expect(jobs.source.outputs?.['sha']).toBe('${{ steps.select.outputs.sha }}');
  expect(jobs.source.permissions).toEqual({ contents: 'read', actions: 'read' });
  for (const stage of [jobs.package, jobs['test-package'], jobs.verify]) {
    expect(stage.needs).toContain('source');
    expect(
      stage.steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['ref'],
    ).toBe(selected);
  }
  expect(jobs.publish.needs).toContain('source');
  expect(jobs.publish.env?.['RELEASE_SOURCE']).toBe(selected);
  expect(jobs.package.env?.['RELEASE_SOURCE']).toBe(selected);
  expect(
    jobs.publish.steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['ref'],
  ).toBe('${{ github.sha }}');
});
