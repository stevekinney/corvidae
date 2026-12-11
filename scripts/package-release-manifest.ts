import assert from 'node:assert/strict';
import { basename, join } from 'node:path';

type PackReceipt = {
  name: string;
  version: string;
  filename: string;
  integrity: string;
  entryCount: number;
};

type PackageIdentity = Pick<PackReceipt, 'name' | 'version' | 'filename'>;

type ReleaseSource = {
  repository: string;
  commit: string;
  run: string;
  attempt: string;
};

/** Binds the package and its npm pack receipt to the source and toolchain that built it. */
export async function releaseManifest(
  directory: string,
  identity: PackageIdentity,
  source: ReleaseSource,
  toolchain: { node: string; npm: string },
) {
  const { filename, name, version } = identity;
  assert.equal(basename(filename), filename, 'Expected a tarball filename');
  assert.match(source.commit, /^[0-9a-f]{40}$/, 'Expected a release source commit');
  assert.match(source.run, /^[0-9]+$/, 'Expected a GitHub run ID');
  assert.match(source.attempt, /^[0-9]+$/, 'Expected a GitHub run attempt');

  const packed = (await Bun.file(join(directory, 'receipt.json')).json()) as
    PackReceipt[] | Record<string, PackReceipt>;
  // npm 11 emits a list. npm 12 keys the same receipts by package name.
  const receipts = Array.isArray(packed) ? packed : Object.values(packed);
  assert.equal(receipts.length, 1, 'Expected one package in the npm receipt');
  const receipt = receipts[0];
  assert.ok(receipt, 'Missing npm pack receipt');
  assert.equal(receipt.name, name, 'Pack receipt names a different package');
  assert.equal(receipt.version, version, 'Pack receipt names a different version');
  assert.equal(receipt.filename, filename, 'Pack receipt names a different tarball');
  assert.ok(
    Number.isSafeInteger(receipt.entryCount) && receipt.entryCount > 0,
    'Pack receipt did not record its entry count',
  );
  const tarball = Bun.file(join(directory, filename));
  const bytes = await tarball.arrayBuffer();
  const integrity = 'sha512-' + new Bun.CryptoHasher('sha512').update(bytes).digest('base64');
  assert.equal(integrity, receipt.integrity, 'Tarball bytes did not match the npm pack receipt');

  return {
    source,
    package: { ...identity, integrity, entries: receipt.entryCount, bytes: bytes.byteLength },
    toolchain: {
      ...toolchain,
      bun: Bun.version,
      platform: process.platform,
      architecture: process.arch,
    },
  };
}

if (import.meta.main) {
  const [directory, name, version, filename, repository, commit, run, attempt, node, npm] =
    process.argv.slice(2);
  if (
    !directory ||
    !name ||
    !version ||
    !filename ||
    !repository ||
    !commit ||
    !run ||
    !attempt ||
    !node ||
    !npm
  ) {
    throw new Error(
      'Usage: package-release-manifest.ts <directory> <name> <version> <tarball> <repository> ' +
        '<commit> <run> <attempt> <node> <npm>',
    );
  }
  const manifest = await releaseManifest(
    directory,
    { name, version, filename },
    { repository, commit, run, attempt },
    { node, npm },
  );
  await Bun.write(
    join(directory, 'release-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}
