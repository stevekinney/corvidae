import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { releaseManifest } from './package-release-manifest.ts';

test('binds the packaged bytes to the build and rejects an altered tarball', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'corvidae-manifest-'));
  const identity = { name: 'armorer', version: '3.0.0', filename: 'armorer-3.0.0.tgz' };
  const source = {
    repository: 'example/corvidae',
    commit: 'a'.repeat(40),
    run: '123',
    attempt: '2',
  };
  const toolchain = { node: 'v24.22.3', npm: '11.19.1' };
  const contents = Buffer.from('npm package fixture');
  const integrity = 'sha512-' + createHash('sha512').update(contents).digest('base64');
  const receipt = { ...identity, integrity, entryCount: 1 };
  const tarball = join(directory, identity.filename);

  try {
    await Bun.write(tarball, contents);
    for (const packed of [[receipt], { [identity.name]: receipt }]) {
      await Bun.write(join(directory, 'receipt.json'), JSON.stringify(packed));
      expect(await releaseManifest(directory, identity, source, toolchain)).toMatchObject({
        source,
        package: { ...identity, integrity, entries: 1, bytes: contents.byteLength },
        toolchain,
      });
    }
    await Bun.write(tarball, 'altered bytes');
    await assert.rejects(
      releaseManifest(directory, identity, source, toolchain),
      /Tarball bytes did not match the npm pack receipt/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
