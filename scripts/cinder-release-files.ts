import { existsSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Whether a path, relative to the workspace, lies in a documentation example directory. The
 * metadata already carries each example's code and no published export imports the files, so the
 * package leaves them out; their sample identifiers would otherwise read as credentials to the
 * release secret scan.
 */
export function isExampleDirectory(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).includes('examples');
}

const testFilename = /(?:[-.](?:fixtures?|test-helpers?|test-support)|\.(?:test|spec))(?:\..+)?$/;

/** The recursive copy visits directories, while the vendored glob may only see their files. */
export function isTestArtifact(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const filename = parts.at(-1) ?? '';
  return (
    parts.includes('__tests__') ||
    parts.includes('__fixtures__') ||
    testFilename.test(filename) ||
    /-harness\.svelte(?:\.(?:d\.)?ts)?$/.test(filename)
  );
}

/**
 * Give the isolated build only the packages it bundles. An isolated installation places them
 * in the vendored workspaces, while a hoisted installation can place them at the repository root.
 * Search in staging order, with the root last so it cannot shadow a workspace's installation.
 * Copy the bundle inputs so Bun's source comments resolve inside the staging directory.
 */
export async function copyBundledDependencies(
  scratch: string,
  roots: readonly string[],
  dependencies: readonly string[],
): Promise<void> {
  for (const name of dependencies) {
    const installed = roots.map((root) => join(root, 'node_modules', name)).find(existsSync);
    if (!installed) throw new Error(`Missing bundled dependency: ${name}`);
    const destination = join(scratch, 'node_modules', name);
    await mkdir(dirname(destination), { recursive: true });
    await cp(installed, destination, { recursive: true, dereference: true });
  }
}
