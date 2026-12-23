import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';

import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';

const repository = join(import.meta.dir, '..');
const markdownVersion = '0.8.0';
const fixtureVersion = '0.0.0';

async function run(command: string[]): Promise<void> {
  const result = await runWithHangGuard(command, {
    cwd: repository,
    // Packing works through every package and announces each step: the guard bounds the
    // silence between steps, not their sum, which a loaded runner can stretch past it.
    outputIsProgress: true,
  });
  if (!result.success) {
    throw new Error(
      `${command.join(' ')} failed (${result.exitCode}):\n${result.stderr.toString()}\n${result.stdout.toString()}`,
    );
  }
}

async function exercisePackedConsumers() {
  const output = await mkdtemp(join(tmpdir(), 'corvidae-consumer-tarballs-'));
  try {
    await run([
      'bun',
      'scripts/pack-cinder-release.ts',
      '--package',
      'cinder',
      '--version',
      fixtureVersion,
      '--markdown-version',
      markdownVersion,
      '--outdir',
      output,
    ]);
    const extracted = join(output, 'extracted');
    await mkdir(extracted);
    await run([
      'tar',
      '-xzf',
      join(output, `lostgradient-cinder-${fixtureVersion}.tgz`),
      '-C',
      extracted,
    ]);
    expect(await Bun.file(join(extracted, 'package/README.md')).text()).toBe(
      await Bun.file(join(repository, 'components/core/README.public.md')).text(),
    );
    const dist = join(extracted, 'package/dist');
    const facts = await Bun.file(
      join(repository, 'components/button/.metadata/component-facts.json'),
    ).json();
    expect(facts['button']).toBeDefined();
    expect(
      await Bun.file(join(repository, 'components/core/.metadata/component-facts.json')).exists(),
    ).toBe(false);
    expect(await Bun.file(join(extracted, 'package/.metadata/component-facts.json')).exists()).toBe(
      false,
    );
    let compiledFiles = 0;
    for await (const path of new Bun.Glob('**/*.js').scan({ cwd: dist })) {
      compiledFiles += 1;
      const source = await Bun.file(join(dist, path)).text();
      expect(source, path).not.toContain('corvidae-cinder-release-');
      expect(source, path).not.toContain(repository);
      expect(source, path).not.toContain(repository.slice(parse(repository).root.length));
    }
    expect(compiledFiles).toBeGreaterThan(0);
    await run([
      'bun',
      'scripts/pack-agent-library-release.ts',
      '--package',
      'armorer',
      '--version',
      fixtureVersion,
      '--outdir',
      output,
    ]);
    return await runWithHangGuard(
      [
        'bun',
        'scripts/verify-consumable-release-set.ts',
        join(output, `lostgradient-cinder-${fixtureVersion}.tgz`),
        join(output, `armorer-${fixtureVersion}.tgz`),
      ],
      { cwd: repository },
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

const result = await exercisePackedConsumers();
test('the Cinder and Armorer tarballs work in isolated Worker and local host consumers', () => {
  expect(result.exitCode, `${result.stderr.toString()}\n${result.stdout.toString()}`).toBe(0);
});
