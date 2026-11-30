import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { failedPhaseOf, inPhase, type PhaseResult } from './installed-release-phase.ts';
import { buildSharedReleaseArchive } from './test-installed-release-archive.ts';
import { runInstalledRelease } from './test-installed-release.ts';

const sourceSha = 'b'.repeat(40);
const state = async () => ({ status: '', sourceSha });

// spawn-free: build, repository state, manifest and unpack are injected stubs, so no process starts.
test('records the source SHA and SHA-256 of the one archive it builds', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'installed-release-archive-record-'));
  try {
    let builds = 0;
    const record = await buildSharedReleaseArchive({
      directory,
      readRepositoryState: state,
      readManifest: async () => ({ sourceSha }),
      build: async () => {
        builds += 1;
        const archive = join(directory, 'fixture.tar.gz');
        await writeFile(archive, 'archive bytes');
        return archive;
      },
    });
    expect(builds).toBe(1);
    expect(record.sourceSha).toBe(sourceSha);
    expect(record.sha256).toBe(createHash('sha256').update('archive bytes').digest('hex'));
    expect(await Bun.file(join(directory, 'archive-record.json')).json()).toEqual(record);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// spawn-free: build, repository state, manifest and unpack are injected stubs, so no process starts.
test('reports a failed build as the build phase', async () => {
  const failure = new Error('compile failed');
  const error = await rejectionOf(
    buildSharedReleaseArchive({
      directory: tmpdir(),
      readRepositoryState: state,
      build: async () => {
        throw failure;
      },
    }),
  );
  expect(error).toBe(failure);
  expect(failedPhaseOf(error)).toBe('build');
});

// spawn-free: build, repository state, manifest and unpack are injected stubs, so no process starts.
test('reports an archive from another revision as the archive-verification phase', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'installed-release-archive-mismatch-'));
  try {
    const error = await rejectionOf(
      buildSharedReleaseArchive({
        directory,
        readRepositoryState: state,
        readManifest: async () => ({ sourceSha: 'c'.repeat(40) }),
        build: async () => {
          const archive = join(directory, 'fixture.tar.gz');
          await writeFile(archive, 'x');
          return archive;
        },
      }),
    );
    expect(String(error)).toContain('did not match checkout');
    expect(failedPhaseOf(error)).toBe('archive-verification');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('keeps the innermost phase and the error identity', async () => {
  const results: PhaseResult[] = [];
  const failure = new Error('inner');
  const error = await rejectionOf(
    inPhase(
      'installed-journey',
      () => inPhase('relocation', () => Promise.reject(failure)),
      results,
    ),
  );
  expect(error).toBe(failure);
  expect(failedPhaseOf(failure)).toBe('relocation');
  expect(results).toEqual([{ phase: 'installed-journey', exit: 1 }]);
});

// spawn-free: build, repository state, manifest and unpack are injected stubs, so no process starts.
test('names the failing phase in the failure receipt for each journey step', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'installed-release-phase-receipt-'));
  const unpack = async (_archive: string, prefix: string) => {
    const executable = `${prefix}/interborough/bin/interborough`;
    const { mkdir } = await import('node:fs/promises');
    await mkdir(`${prefix}/interborough/bin`, { recursive: true });
    await mkdir(`${prefix}/interborough/share/interborough/plugin-runtime/node_modules`, {
      recursive: true,
    });
    await writeFile(executable, 'fixture');
    return {
      executable,
      sha256: 'fixture-hash',
      manifest: { sourceSha: 'a'.repeat(40), target: 'darwin-arm64' },
    };
  };
  const failureReceipt = async (name: string) => {
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(join(directory, name));
    const files = entries.filter((file) => file.includes('failure'));
    return Bun.file(join(directory, name, files[0] ?? '')).json();
  };
  try {
    const arguments_ = (name: string) => [
      '--archive',
      './fixture.tar.gz',
      '--evidence',
      join(directory, name),
    ];
    await rejectionOf(
      runInstalledRelease(arguments_('verify'), {
        unpack: async () => {
          throw new Error('bad archive');
        },
      }),
    );
    const verify = await failureReceipt('verify');
    expect(verify.failure.phase).toBe('archive-verification');
    await rejectionOf(
      runInstalledRelease(arguments_('installed'), {
        unpack,
        runInstalled: async () => {
          throw new Error('journey failed');
        },
      }),
    );
    const installed = await failureReceipt('installed');
    expect(installed.failure.phase).toBe('installed-journey');
    expect(installed.phases).toEqual([
      { phase: 'archive-verification', exit: 0 },
      { phase: 'installed-journey', exit: 1 },
    ]);
    let calls = 0;
    await rejectionOf(
      runInstalledRelease(arguments_('relocated'), {
        unpack,
        runInstalled: async (_executable, prefix) => {
          const { mkdir } = await import('node:fs/promises');
          await mkdir(`${prefix}/home/plugins`, { recursive: true });
          calls += 1;
          if (calls === 2) throw new Error('relocated journey failed');
          return [];
        },
      }),
    );
    const relocated = await failureReceipt('relocated');
    expect(relocated.failure.phase).toBe('relocated-journey');
    await rejectionOf(
      runInstalledRelease(arguments_('relocation'), {
        unpack,
        runInstalled: async (_executable, prefix) => {
          const { mkdir } = await import('node:fs/promises');
          await mkdir(`${prefix}/home/plugins`, { recursive: true });
          await rm(`${prefix}/interborough`, { recursive: true, force: true });
          return [];
        },
      }),
    );
    const relocation = await failureReceipt('relocation');
    expect(relocation.failure.phase).toBe('relocation');
    expect(relocation.phases.at(-1)).toEqual({ phase: 'relocation', exit: 1 });
    const { readdir } = await import('node:fs/promises');
    await rejectionOf(
      runInstalledRelease(arguments_('cleanup'), {
        unpack,
        runInstalled: async (_executable, prefix) => {
          const { mkdir } = await import('node:fs/promises');
          await mkdir(`${prefix}/home/plugins`, { recursive: true });
          return [];
        },
        remove: async () => {
          throw new Error('cannot remove');
        },
      }),
    );
    const cleanup = await failureReceipt('cleanup');
    expect(cleanup.failure.phase).toBe('cleanup');
    expect(cleanup.phases.at(-1)).toEqual({ phase: 'cleanup', exit: 1 });
    const cleanupFiles = await readdir(join(directory, 'cleanup'));
    expect(cleanupFiles.filter((file) => !file.includes('failure'))).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
