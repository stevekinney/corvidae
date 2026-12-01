import { expect, test } from 'bun:test';
import { z } from 'zod';

const job = z.object({
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  steps: z.array(
    z.object({
      id: z.string().optional(),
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

test('installs Bun for every package whose registry smoke runs under Bun', () => {
  const verify = jobs.verify.steps.find((step) => step.run?.includes('npm audit signatures'))?.run;
  const setupBun = jobs.verify.steps.find((step) => step.uses?.startsWith('oven-sh/setup-bun@'));
  expect(verify).toBeDefined();
  // Each smoke branch opens with the package it checks and runs until the next branch.
  const branches = [
    ...(verify ?? '').matchAll(
      /"\$NPM_NAME" == '@lostgradient\/([a-z-]+)' \]\]; then\n([\s\S]*?)(?=\n\s*(?:elif|else)\b)/g,
    ),
  ];
  const runUnderBun = branches
    .filter(([, , body]) => /^\s*bun\b/m.test(body ?? ''))
    .map(([, name]) => name);
  const installed = [...(setupBun?.if ?? '').matchAll(/inputs\.package == '([a-z-]+)'/g)].map(
    ([, name]) => name,
  );
  expect(runUnderBun.length).toBeGreaterThan(0);
  expect(installed).toEqual(expect.arrayContaining(runUnderBun));
});
