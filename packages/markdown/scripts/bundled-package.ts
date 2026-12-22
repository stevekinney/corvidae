import { realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

/**
 * A bundler may read through a nested package.json that only sets the JS module type.
 * Stop at the installed package boundary, even for scoped and nested dependencies, so a
 * missing identity cannot silently charge the bundled code to its parent package.
 */
export async function bundledPackageRoot(input: string): Promise<string> {
  const parts = input.split(sep);
  const modules = parts.lastIndexOf('node_modules');
  const name = parts[modules + 1];
  const end = modules + (name?.startsWith('@') ? 3 : 2);
  if (modules < 0 || !name || end >= parts.length)
    throw new Error(`No package manifest for bundled input ${input}`);
  const directory = parts.slice(0, end).join(sep);
  const manifest = Bun.file(join(directory, 'package.json'));
  if (!(await manifest.exists())) throw new Error(`No package manifest for bundled input ${input}`);
  const identity = (await manifest.json()) as { name?: unknown; version?: unknown };
  if (
    typeof identity.name !== 'string' ||
    !identity.name ||
    typeof identity.version !== 'string' ||
    !identity.version
  ) {
    throw new Error(`Missing package identity for bundled input ${input}`);
  }
  return realpath(directory);
}
