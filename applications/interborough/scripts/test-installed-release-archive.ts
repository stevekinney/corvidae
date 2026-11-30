import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildRelease, readRepositoryState, type RepositoryState } from './build-release.ts';
import { inPhase } from './installed-release-phase.ts';

/** The one archive a verification run builds, with the identity both journeys must consume. */
export type SharedReleaseArchive = {
  readonly archive: string;
  readonly sourceSha: string;
  readonly sha256: string;
};

export type SharedReleaseArchiveOperations = {
  readonly build?: (argv: readonly string[]) => Promise<string>;
  readonly readRepositoryState?: () => Promise<RepositoryState>;
  /** Reads `release.json` out of the archive; the default shells out to `tar`. */
  readonly readManifest?: (archive: string) => Promise<Record<string, unknown>>;
  /** Where the archive lives; the default is a fresh directory outside the checkout. */
  readonly directory?: string;
};

async function readManifestWithTar(archive: string): Promise<Record<string, unknown>> {
  const result = Bun.spawnSync(['tar', '-xzOf', archive, 'interborough/release.json']);
  if (result.exitCode !== 0) throw new Error(`tar failed: ${result.stderr.toString()}`);
  return JSON.parse(result.stdout.toString()) as Record<string, unknown>;
}

/**
 * Builds the release archive once and records the source SHA and SHA-256 it carries, in the
 * `build` and `archive-verification` phases. Later phases consume the returned path and compare
 * their own receipts against the returned identity, so every journey tests the same bytes.
 */
export async function buildSharedReleaseArchive(
  operations: SharedReleaseArchiveOperations = {},
): Promise<SharedReleaseArchive> {
  const directory =
    operations.directory ?? (await mkdtemp(join(tmpdir(), 'interborough-installed-release-')));
  const readState = operations.readRepositoryState ?? (() => readRepositoryState());
  const archive = await inPhase('build', async () =>
    (operations.build ?? buildRelease)([
      '--version',
      '0.0.0-test',
      '--outdir',
      join(directory, 'release'),
    ]),
  );
  return inPhase('archive-verification', async () => {
    const { sourceSha } = await readState();
    const manifest = await (operations.readManifest ?? readManifestWithTar)(archive);
    if (manifest['sourceSha'] !== sourceSha)
      throw new Error(
        `Archive source SHA ${String(manifest['sourceSha'])} did not match checkout ${sourceSha}`,
      );
    const sha256 = createHash('sha256')
      .update(await readFile(archive))
      .digest('hex');
    const record = { archive, sourceSha, sha256 };
    await writeFile(join(directory, 'archive-record.json'), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  });
}

let shared: Promise<SharedReleaseArchive> | undefined;
let sharedDirectory: string | undefined;

/**
 * The archive for this process, built on first use and reused by every later caller, including
 * other test files in the same run. A failed build is remembered, so dependents fail with the same
 * `build` phase instead of rebuilding. The directory is outside the checkout and removed on exit.
 */
export function sharedReleaseArchive(): Promise<SharedReleaseArchive> {
  if (shared === undefined) {
    shared = (async () => {
      sharedDirectory = await mkdtemp(join(tmpdir(), 'interborough-installed-release-archive-'));
      process.once('exit', () => {
        if (sharedDirectory !== undefined)
          rmSync(sharedDirectory, { recursive: true, force: true });
      });
      return buildSharedReleaseArchive({ directory: sharedDirectory });
    })();
  }
  return shared;
}

/** Removes the shared archive directory now, for callers that want it gone before exit. */
export async function removeSharedReleaseArchive(): Promise<void> {
  const directory = sharedDirectory;
  shared = undefined;
  sharedDirectory = undefined;
  if (directory !== undefined) await rm(directory, { recursive: true, force: true });
}
