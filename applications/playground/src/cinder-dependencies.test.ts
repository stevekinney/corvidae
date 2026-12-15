import { describe, expect, it } from 'bun:test';
import { dirname, join } from 'node:path';

import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';

type Manifest = Partial<
  Record<'dependencies' | 'devDependencies' | 'peerDependencies' | 'optionalDependencies', object>
>;

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

async function readManifest(directory: string): Promise<Manifest> {
  return Bun.file(join(directory, 'package.json')).json();
}

function declaredNames(manifest: Manifest): string[] {
  return DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}));
}

describe('the playground depends on Cinder alone among Cinder packages', () => {
  it('declares none of the workspaces Cinder splits out (tokens, foundation, families)', async () => {
    const cinder = await readManifest(CINDER_COMPONENT_SOURCE.packageRoot);
    const componentsDirectory = dirname(CINDER_COMPONENT_SOURCE.packageRoot);
    // A split-out workspace is a `components/*` workspace Cinder itself depends on at runtime.
    const splitOut = Object.keys(cinder.dependencies ?? {}).filter(
      (name) =>
        name.startsWith('@lostgradient/') &&
        dirname(dirname(dirname(Bun.resolveSync(name, CINDER_COMPONENT_SOURCE.packageRoot)))) ===
          componentsDirectory,
    );
    // The check below would pass vacuously if the filter matched nothing.
    expect(splitOut).toContain('@lostgradient/tokens');

    const playground = declaredNames(await readManifest(join(import.meta.dir, '..')));
    expect(playground.filter((name) => splitOut.includes(name))).toEqual([]);
    expect(playground).toContain('@lostgradient/cinder');
  });
});
