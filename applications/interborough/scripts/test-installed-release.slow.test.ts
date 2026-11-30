import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sharedReleaseArchive } from './test-installed-release-archive.ts';
import { runInstalledRelease } from './test-installed-release.ts';

const supported = process.platform === 'darwin' && process.arch === 'arm64';

// Each phase below is its own test with its own clock, and both journeys consume the one archive.
beforeAll(() => {
  if (!supported) return;
  expect(Bun.which('bun', { PATH: '/usr/bin:/bin' })).toBeNull();
  expect(Bun.which('node', { PATH: '/usr/bin:/bin' })).toBeNull();
});

// load-proof: builds the real signed artifact and exercises installed process and browser boundaries.
// spawn-free: real archive and supervised lifecycle are the acceptance subject, under the approved slow-test deadline.
test('builds one archive and records its source SHA and SHA-256', async () => {
  if (!supported) return;
  const archive = await sharedReleaseArchive();
  expect(archive.sourceSha).toMatch(/^[0-9a-f]{40}$/);
  expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/);
}, 240_000);

// load-proof: builds the real signed artifact and exercises installed process and browser boundaries.
// spawn-free: real archive and supervised lifecycle are the acceptance subject, under the approved slow-test deadline.
test('runs the installed release journey from the built archive', async () => {
  if (!supported) return;
  const archive = await sharedReleaseArchive();
  const output = await mkdtemp(join(tmpdir(), 'interborough-installed-release-archive-journey-'));
  try {
    const evidence = await runInstalledRelease([
      '--archive',
      archive.archive,
      '--evidence',
      join(output, 'evidence'),
    ]);
    expect(evidence).toMatch(/installed-release-.*\.json$/);
    const receipt = await Bun.file(evidence).json();
    expect(receipt.archive.sha256).toBe(archive.sha256);
    expect(receipt.archive.manifest.sourceSha).toBe(archive.sourceSha);
    console.info(JSON.stringify(receipt));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 240_000);

// load-proof: builds the real signed artifact and exercises installed process and browser boundaries.
// spawn-free: real archive and supervised lifecycle are the acceptance subject, under the approved slow-test deadline.
test('runs the installed release journey from the npm bin link of the same archive', async () => {
  if (!supported) return;
  const archive = await sharedReleaseArchive();
  const output = await mkdtemp(join(tmpdir(), 'interborough-installed-release-command-'));
  try {
    const extracted = await runWithHangGuard(['tar', '-xzf', archive.archive, '-C', output]);
    expect(extracted.exitCode).toBe(0);
    const npmBin = join(output, 'node_modules', '.bin');
    await mkdir(npmBin, { recursive: true });
    await symlink(
      join(output, 'interborough', 'bin', 'interborough'),
      join(npmBin, 'interborough'),
    );
    const evidence = await runInstalledRelease([
      '--command',
      join(npmBin, 'interborough'),
      '--evidence',
      join(output, 'evidence'),
    ]);
    expect(evidence).toMatch(/installed-release-.*\.json$/);
    const receipt = await Bun.file(evidence).json();
    expect(receipt.outcome).toBe('pass');
    console.info(JSON.stringify(receipt));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 240_000);
