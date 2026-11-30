import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

const dependencyFields = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;
// A registry install resolves every name to a published version. These protocols name something
// else: a workspace member, a symlink, or a local archive.
const localProtocol = /^(workspace|link|file):/;
const lockfileReference = /@(workspace|link|file):/;

/**
 * Lists every way the project installed at `root` reaches something other than the npm registry:
 * a dependency range that names a workspace, link or file, a lockfile entry that does, and an
 * installed package that is a symlink. An empty list means the installed tree is registry only.
 */
export async function findLocalReferences(root: string): Promise<string[]> {
  const references: string[] = [];
  for await (const path of new Bun.Glob('**/package.json').scan({ cwd: root, dot: true })) {
    const manifest: unknown = JSON.parse(await Bun.file(join(root, path)).text());
    if (typeof manifest !== 'object' || manifest === null) continue;
    for (const field of dependencyFields) {
      const dependencies: unknown = (manifest as Record<string, unknown>)[field];
      if (typeof dependencies !== 'object' || dependencies === null) continue;
      for (const [name, range] of Object.entries(dependencies)) {
        if (typeof range === 'string' && localProtocol.test(range)) {
          references.push(`${path}: ${field} ${name} is ${range}`);
        }
      }
    }
  }
  const lockfile = Bun.file(join(root, 'bun.lock'));
  if (await lockfile.exists()) {
    const lockfileText = await lockfile.text();
    for (const line of lockfileText.split('\n')) {
      if (lockfileReference.test(line)) references.push(`bun.lock: ${line.trim()}`);
    }
  }
  const modules = join(root, 'node_modules');
  for (const entry of await readdir(modules, { withFileTypes: true }).catch(() => [])) {
    const scoped = entry.name.startsWith('@') ? await readdir(join(modules, entry.name)) : [];
    const directories = entry.name.startsWith('@')
      ? scoped.map((name) => join(modules, entry.name, name))
      : [join(modules, entry.name)];
    for (const directory of directories) {
      const status = await lstat(directory);
      if (status.isSymbolicLink()) {
        references.push(`${relative(root, directory)} is a symlink`);
      }
    }
  }
  return references;
}
