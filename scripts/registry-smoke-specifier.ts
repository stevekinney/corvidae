import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type ExportsField = string | Record<string, unknown> | null | undefined;

/**
 * Picks the specifier the post-publication smoke test imports: the package root
 * when it exports ".", otherwise the first exported subpath (the rule the
 * pre-publication verifier uses). A package with no root entry, such as
 * credentials, would otherwise throw ERR_PACKAGE_PATH_NOT_EXPORTED.
 */
export function selectRegistrySmokeSpecifier(name: string, exportsField: ExportsField): string {
  if (typeof exportsField === 'string') return name;
  const subpaths = Object.keys(exportsField ?? {});
  if (subpaths.includes('.')) return name;
  const first = subpaths.find(
    (subpath) =>
      subpath.startsWith('./') && !subpath.includes('*') && !subpath.endsWith('package.json'),
  );
  if (first === undefined) throw new Error(`${name} exports no importable entry point.`);
  return `${name}/${first.slice(2)}`;
}

if (import.meta.main) {
  const [consumer, name] = process.argv.slice(2);
  if (!consumer || !name) throw new Error('Usage: registry-smoke-specifier.ts <consumer> <name>');
  const manifestFile = join(consumer, 'node_modules', ...name.split('/'), 'package.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { exports?: ExportsField };
  console.log(selectRegistrySmokeSpecifier(name, manifest.exports));
}
