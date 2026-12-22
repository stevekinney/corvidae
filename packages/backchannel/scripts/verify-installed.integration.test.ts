/**
 * COR-3230: the release packer builds Backchannel from this tree, npm installs the tarball into a
 * directory outside the workspace, and `verify-installed.ts` holds it against the released reader of
 * revision 1. It needs the network, for that reader, TypeScript and the published dependencies.
 *
 * The pack and the runs are the behavior under test, so they happen once at module scope, off
 * Bun's per-test clock; the tests assert on the results.
 */
import { $ } from 'bun';
import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PRIOR_READER, verifyInstalledBackchannel } from './verify-installed.ts';

const repository = join(import.meta.dir, '../../..');
const version = '0.0.0-local.0';
const work = await realpath(await mkdtemp(join(tmpdir(), 'mixed-version-consumer-')));
afterAll(() => rm(work, { recursive: true, force: true }));

// The published Credentials of the prior reader's release, so that npm can resolve it.
await $`bun scripts/pack-agent-library-release.ts --package backchannel --version ${version} --credentials-version ${PRIOR_READER.version} --outdir ${work}`
  .cwd(repository)
  .quiet();
await Bun.write(join(work, 'package.json'), '{"private":true,"type":"module"}');
await $`npm install --ignore-scripts --no-audit --no-fund ${join(work, `lostgradient-backchannel-${version}.tgz`)}`
  .cwd(work)
  .quiet();
const report = await verifyInstalledBackchannel(work);

// A dispatch is one model call; the fixture's description counts them by hand.
test.each(['node', 'bun --no-install'])(
  '%s: the candidate reader counts every dispatch once, the released reader only revision 1',
  (runtime) => {
    expect(report.observed[runtime]).toMatchObject({
      candidate: { calls: { 'tenant-a': 4, 'tenant-b': 2 }, duplicates: 12, refused: 0 },
      prior: { calls: { 'tenant-a': 3, 'tenant-b': 1 }, duplicates: 7, refused: 10 },
    });
  },
);

// The check itself refuses a link, another source or a private workspace in either closure.
test('both consumers install the package, and its event schemas import Zod alone', () => {
  for (const names of [report.closure.candidate, report.closure.prior]) {
    expect(names).toContain('@lostgradient/backchannel');
  }
  expect(report.schemaImports).toEqual(['zod']);
});
