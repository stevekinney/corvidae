/**
 * The local candidate of a library release (COR-3240): the identity of the source it was packed
 * from, the receipt that records it, and the checks a packed archive passes before a consumer
 * installs it. `verify-agent-library-release.ts` runs them for `model-connections`.
 */
import { $ } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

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
 * reports, untracked files included, is refused: its archive would not match the commit.
 */
export function sourceShaOf(head: string, status: string): string {
  if (status.trim() !== '') {
    throw new Error(
      `The tree is dirty, so no commit describes what would be packed. Commit or remove these first:\n${status.trimEnd()}`,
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

export async function integrityOf(tarball: string): Promise<string> {
  const hash = new Bun.CryptoHasher('sha512').update(await Bun.file(tarball).bytes());
  return 'sha512-' + hash.digest('base64');
}

// Shapes of credential values. A detector's own `sk-` or `Bearer ` prefix is too short to match.
const secretPatterns: readonly RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/u,
  /Bearer [A-Za-z0-9._~+/-]{16,}/u,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/u,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/u,
];

// What a transpiled library ships: its manifest, its two documents and its compiled modules, with
// private workspace sources only where the packer inlines them.
const shippedFile =
  /^(?:package\.json|README\.md|LICENSE|dist\/(?:internal\/cryptography\/)?[a-z0-9-]+(?:\.js|\.d\.ts))$/u;
const testFile = /\.(?:test|test-support|workerd-suite)\./u;

const packedManifestSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  exports: z.record(z.string(), z.record(z.string(), z.string())),
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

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
 * with its files, nothing but shipped files, no workspace or catalog link, no secret-shaped value and
 * no specifier the archive or its manifest cannot resolve. With a receipt it must also be that
 * candidate: the same version, the same bytes and packed from `sourceSha`.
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
      if (!shippedFile.test(file) || testFile.test(file)) {
        throw new Error(`Unexpected file in the archive: ${file}`);
      }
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
      if (secretPatterns.some((pattern) => pattern.test(text))) {
        throw new Error(`Secret-shaped value in ${file}`);
      }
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
