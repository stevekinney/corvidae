import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceParentDirectories } from './workspace-directories.ts';

export type RegistrySmokeRuntime = 'bun' | 'node';

export type WorkspaceManifest = { directory: string; manifest: Record<string, unknown> };

/**
 * Reads the runtime the post-publication smoke test imports a package under: the workspace
 * manifest's `registrySmokeRuntime` field, or Node when it declares none. A package whose entry
 * points load only under Bun (a `bun:` import, TypeScript source, Svelte components) declares
 * `"registrySmokeRuntime": "bun"` beside its other fields, so the release workflow keeps no list of
 * such packages. Any other value is a typo that would silently smoke-test under the wrong runtime,
 * so it throws.
 */
export function registrySmokeRuntime(manifest: Record<string, unknown>): RegistrySmokeRuntime {
  const declared = manifest['registrySmokeRuntime'];
  if (declared === undefined) return 'node';
  if (declared === 'bun' || declared === 'node') return declared;
  throw new Error(
    `${String(manifest['name'])} declares registrySmokeRuntime ${JSON.stringify(declared)}; use "bun" or "node".`,
  );
}

/** Every workspace manifest below `root`, with the directory that holds it. */
export function readWorkspaceManifests(root: string): WorkspaceManifest[] {
  const found: WorkspaceManifest[] = [];
  for (const parent of workspaceParentDirectories) {
    if (!existsSync(join(root, parent))) continue;
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const directory = join(root, parent, entry.name);
      const file = join(directory, 'package.json');
      if (entry.isDirectory() && existsSync(file)) {
        found.push({
          directory,
          manifest: JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>,
        });
      }
    }
  }
  return found;
}

/** Read the workspace declaration, or the clean install for a release assembled from source. */
export function registrySmokeRuntimeOf(
  root: string,
  name: string,
  consumer?: string,
): RegistrySmokeRuntime {
  const match = readWorkspaceManifests(root).find((entry) => entry.manifest['name'] === name);
  if (match !== undefined) return registrySmokeRuntime(match.manifest);
  if (consumer !== undefined) {
    const installed = join(consumer, 'node_modules', ...name.split('/'), 'package.json');
    const manifest = JSON.parse(readFileSync(installed, 'utf8')) as Record<string, unknown>;
    if (manifest['name'] === name) return registrySmokeRuntime(manifest);
  }
  throw new Error(`No workspace package is named ${name}.`);
}

// The release workflow runs this file under Node, so the entry check must not depend on Bun.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, name, consumer] = process.argv.slice(2);
  if (!root || !name) throw new Error('Usage: registry-smoke-runtime.ts <root> <name> [consumer]');
  console.log(registrySmokeRuntimeOf(root, name, consumer));
}
