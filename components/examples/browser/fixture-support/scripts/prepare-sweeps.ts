import { repositoryPackageSuite } from '@lostgradient/testing/browser/package-suite';
import { dirname, resolve } from 'node:path';

import { prepareManifest } from '@lostgradient/testing/browser/prepare-manifest';
import { defaultManifestLayout } from './prepare-manifest.ts';

/** Prepare the shared manifest and each package's owned slugs before collecting the aggregate suite. */
export async function prepareSweeps(root: string): Promise<void> {
  await prepareManifest(defaultManifestLayout);
  const paths = new Bun.Glob(
    '{components,packages}/*/browser/tests/components-sweep.playwright.ts',
  );
  for await (const path of paths.scan({ cwd: root, absolute: true })) {
    const suite = await repositoryPackageSuite(dirname(dirname(path)));
    await suite.prepare();
  }
}

if (import.meta.main) await prepareSweeps(resolve(import.meta.dirname, '../../../../..'));
