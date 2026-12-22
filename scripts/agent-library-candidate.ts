/**
 * The local candidate of a library release (COR-3240): the identity of the source it is packed
 * from, the checkout it is built in, the receipt that records it, and the checks a packed archive
 * passes before a consumer installs it. `verify-agent-library-release.ts` runs them.
 */
import { $ } from 'bun';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

import { libraryManifests, releaseEntries } from './agent-library-release-entries.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';

const repository = resolve(import.meta.dir, '..');

/** What a local candidate is, written beside its archive. It is never a published release. */
export const candidateReceiptSchema = z.strictObject({
  name: z.string(),
  version: z.string(),
  sourceSha: z.string().regex(/^[0-9a-f]{40}$/u),
  integrity: z.string().startsWith('sha512-'),
  published: z.literal(false),
});

export type CandidateReceipt = z.infer<typeof candidateReceiptSchema>;

/**
 * The commit a candidate packed from this tree may name. A tree with any change `git status`
 * reports, untracked files included, is refused: the candidate is built from the commit, so it would
 * silently leave those changes out.
 */
export function sourceShaOf(head: string, status: string): string {
  if (status.trim() !== '') {
    throw new Error(
      `The tree is dirty, and a candidate is built from its commit, without these. Commit or remove them first:\n${status.trimEnd()}`,
    );
  }
  return head.trim();
}

/** {@link sourceShaOf} the repository as it is now. */
export async function readSourceSha(): Promise<string> {
  const head = await $`git rev-parse HEAD`.cwd(repository).text();
  const status = await $`git status --porcelain --untracked-files=all`.cwd(repository).text();
  return sourceShaOf(head, status);
}

/** Runs one step of the build in its own process group, which an interrupt ends whole. */
async function step(
  command: string[],
  cwd: string,
  temporary: string,
  interrupted: AbortSignal,
): Promise<void> {
  interrupted.throwIfAborted();
  const child = Bun.spawn(command, {
    cwd,
    // Whatever a step stages in the temporary directory goes away with the checkout.
    env: { ...rootScriptEnvironment(), TMPDIR: temporary },
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  });
  const stop = () => process.kill(-child.pid, 'SIGTERM');
  interrupted.addEventListener('abort', stop);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    interrupted.throwIfAborted();
    if (exitCode !== 0) {
      throw new Error(`${command.join(' ')} failed (${exitCode}):\n${stderr}\n${stdout}`);
    }
  } finally {
    interrupted.removeEventListener('abort', stop);
  }
}

/**
 * Packs a library from the files of one commit and nothing else: an export of the commit into a new
 * temporary directory, with its own dependencies installed from the lockfile (from Bun's cache where
 * it has them) and its own release packer. No file of the working tree, ignored or generated, is
 * read, and no Git worktree is registered. The directory is removed when the pack ends, fails or is
 * interrupted by SIGINT or SIGTERM.
 */
export async function packFromCommit(options: {
  readonly sourceSha: string;
  readonly library: string;
  readonly version: string;
  readonly destination: string;
}): Promise<void> {
  const { sourceSha, library, version, destination } = options;
  const directory = await mkdtemp(join(tmpdir(), 'corvidae-candidate-source-'));
  const controller = new AbortController();
  const interrupt = (signal: NodeJS.Signals) =>
    controller.abort(new Error(`Interrupted by ${signal}: no candidate was made`));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const checkout = join(directory, 'checkout');
    const exported = join(directory, 'source.tar');
    await mkdir(checkout);
    await step(
      ['git', 'archive', '--format=tar', '--output', exported, sourceSha],
      repository,
      directory,
      controller.signal,
    );
    await step(['tar', '-xf', exported, '-C', checkout], directory, directory, controller.signal);
    await step(
      ['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'],
      checkout,
      directory,
      controller.signal,
    );
    await step(
      [
        'bun',
        'scripts/pack-agent-library-release.ts',
        '--package',
        library,
        '--version',
        version,
        '--outdir',
        destination,
      ],
      checkout,
      directory,
      controller.signal,
    );
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await rm(directory, { recursive: true, force: true });
  }
}

export async function integrityOf(tarball: string): Promise<string> {
  const hash = new Bun.CryptoHasher('sha512').update(await Bun.file(tarball).bytes());
  return 'sha512-' + hash.digest('base64');
}

// Credential values by shape, after the kinds the release's gitleaks configuration reports. A
// detector's own `sk-` or `Bearer ` prefix is too short to match.
const secretPatterns: readonly RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/u,
  /Bearer [A-Za-z0-9._~+/-]{16,}/u,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/u,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/u,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}/u,
  /(?<![A-Za-z0-9])eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/u,
  /(?<![A-Za-z0-9])AIza[\w-]{35}/u,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/u,
  /(?<![A-Za-z0-9])xox[abeprs]-[A-Za-z0-9-]{10,}/u,
  /hooks\.slack\.com\/services\/[A-Za-z0-9+/]{40,}/u,
];

// A quoted value assigned to a name that says it is a credential.
const namedValue =
  /(?:api[_-]?key|access[_-]?key|secret|token|password|credential)[\w.-]{0,20}["'`]?\s*(?:=>|=|:)\s*["'`]([\w.+/=~-]{16,})["'`]/giu;

/** Bits of information per character, which separates a random key from a phrase. */
function entropyOf(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    bits -= (count / value.length) * Math.log2(count / value.length);
  }
  return bits;
}

/** Whether text holds what looks like a credential value. It never says which part matched. */
export function holdsSecret(text: string): boolean {
  if (secretPatterns.some((pattern) => pattern.test(text))) return true;
  for (const [, value = ''] of text.matchAll(namedValue)) {
    if (/\d/u.test(value) && /[A-Za-z]/u.test(value) && entropyOf(value) >= 3.5) return true;
  }
  return false;
}

/** The libraries whose archives are compiled JavaScript and declarations, so one scan reads all. */
const scannedLibraries = [
  'model-connections',
  'credentials',
  'cryptography',
  'storage',
  'bungalow',
  'hoard',
] as const;

// What such a library ships: its manifest, its two documents and its compiled modules, with private
// workspace sources only where the packer inlines them.
const shippedFile =
  /^(?:package\.json|README\.md|LICENSE|dist\/(?!internal\/(?!(?:cryptography|lifecycle|mcp)\/))(?:[\w-]+\/)*[\w.-]+(?:\.js|\.d\.ts))$/u;
const testFile = /\.(?:test|test-support|workerd-suite)\./u;

const packedManifestSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  exports: z.record(z.string(), z.record(z.string(), z.string())),
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

/** The package name an archive's manifest gives. */
export async function packedNameOf(tarball: string): Promise<string> {
  const manifest: unknown = await $`tar -xOzf ${tarball} package/package.json`.quiet().json();
  return z.looseObject({ name: z.string() }).parse(manifest).name;
}

/** What {@link checkCandidateArchive} holds an archive of the named package to. */
export async function expectedArchiveOf(
  tarball: string,
): Promise<{ name: string; exportKeys: string[] }> {
  const name = await packedNameOf(tarball);
  const library = scannedLibraries.find((candidate) => libraryManifests[candidate].name === name);
  if (library === undefined) throw new Error(`No archive check covers ${name}`);
  return { name, exportKeys: Object.keys(releaseEntries[library]) };
}

function checkSpecifiers(
  file: string,
  text: string,
  files: ReadonlySet<string>,
  declared: ReadonlySet<string>,
): void {
  for (const { fileName: specifier } of ts.preProcessFile(text, true, true).importedFiles) {
    if (specifier.startsWith('.')) {
      const target = join(dirname(file), specifier);
      const resolved = file.endsWith('.d.ts') ? target.replace(/\.js$/u, '.d.ts') : target;
      if (files.has(resolved)) continue;
    } else {
      const name = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
      if (isBuiltin(specifier) || declared.has(name)) continue;
    }
    throw new Error(`Unresolved specifier "${specifier}" in ${file}`);
  }
}

/**
 * Fails, naming the reason, unless the archive is the library it claims to be: every promised export
 * with its files, no test file and nothing else but shipped files, no workspace or catalog link, no
 * secret-shaped value and no specifier the archive or its manifest cannot resolve. With a receipt it
 * must also be that candidate: the same version, the same bytes and packed from `sourceSha`.
 */
export async function checkCandidateArchive(options: {
  readonly tarball: string;
  readonly name: string;
  readonly exportKeys: readonly string[];
  readonly receipt?: CandidateReceipt | undefined;
  readonly sourceSha?: string | undefined;
}): Promise<{ version: string }> {
  const { tarball, name, exportKeys, receipt, sourceSha } = options;
  const directory = await mkdtemp(join(tmpdir(), 'corvidae-candidate-archive-'));
  try {
    await $`tar -xzf ${tarball} -C ${directory}`.quiet();
    const root = join(directory, 'package');
    const files = new Set(
      await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: root, dot: true, onlyFiles: true })),
    );
    const manifestText = await Bun.file(join(root, 'package.json')).text();
    const manifest = packedManifestSchema.parse(JSON.parse(manifestText));
    if (manifest.name !== name) throw new Error(`Wrong package: ${manifest.name}, not ${name}`);
    if (receipt !== undefined && manifest.version !== receipt.version) {
      throw new Error(
        `Wrong version: the archive is ${manifest.version}, the candidate is ${receipt.version}`,
      );
    }
    for (const key of exportKeys) {
      if (!Object.hasOwn(manifest.exports, key)) throw new Error(`Missing export: ${key}`);
      for (const target of Object.values(manifest.exports[key] ?? {})) {
        if (!files.has(join(target))) throw new Error(`Missing export target: ${key} -> ${target}`);
      }
    }
    for (const file of files) {
      if (testFile.test(file)) throw new Error(`Test file in the archive: ${file}`);
      if (!shippedFile.test(file)) throw new Error(`Unexpected file in the archive: ${file}`);
    }
    if (/"(?:workspace|catalog):/u.test(manifestText)) {
      throw new Error('The packed manifest names a workspace or catalog link');
    }
    const declared = new Set(
      Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }),
    );
    for (const file of files) {
      const text = await Bun.file(join(root, file)).text();
      // The message names the file only: a matched value must never reach a log.
      if (holdsSecret(text)) throw new Error(`Secret-shaped value in ${file}`);
      if (file.endsWith('.js') || file.endsWith('.d.ts')) {
        checkSpecifiers(file, text, files, declared);
      }
    }
    if (receipt !== undefined) {
      if ((await integrityOf(tarball)) !== receipt.integrity) {
        throw new Error('Stale archive: its integrity is not the one the candidate recorded');
      }
      if (sourceSha !== undefined && sourceSha !== receipt.sourceSha) {
        throw new Error(
          `Stale archive: it was packed from ${receipt.sourceSha}, and the tree is at ${sourceSha}`,
        );
      }
    }
    return { version: manifest.version };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
