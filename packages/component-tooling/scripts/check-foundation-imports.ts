/**
 * Foundation imports no family (COR-2084).
 *
 * `components/foundation` holds what more than one Cinder family needs, and Cinder depends on it.
 * A foundation module that imported a family's directory, or Cinder itself, would make the
 * workspace depend on what depends on it, and the family map (`families.json`, derived by
 * `derive-families.ts`) would no longer place it below every family. The map records the
 * derivation, not the rule, so this check holds the rule: a non-test foundation file fails when it
 * imports
 *
 * - a directory `families.json` lists as a family component (`../components/button/button.svelte`),
 * - `@lostgradient/cinder` or one of its subpaths, or
 * - a relative path that leaves the foundation workspace.
 *
 * A test or fixture is exempt (`isTestFile`, the predicate the derivation uses): a test may mount
 * a component to check a shared module, and a foundation test that does is placed in core by
 * `family-rules.json`'s `testMoves`.
 *
 * Run from `components/foundation` as `bun ../../packages/component-tooling/scripts/check-foundation-imports.ts`.
 */

import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectAllSpecifiers } from './check-virtual-list-dependency-free-parser.ts';
import { importSpecifiers, isTestFile } from './derive-families.ts';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultFoundationRoot = resolve(scriptDirectory, '../../../components/foundation');
const defaultFamiliesPath = resolve(scriptDirectory, '../families.json');

const CINDER_PACKAGE = '@lostgradient/cinder';
const SOURCE_FILE = /\.(?:ts|svelte|css)$/;

export interface FoundationImportViolation {
  /** The importing file, relative to the foundation workspace. */
  filePath: string;
  specifier: string;
  reason: string;
}

/** The component directories the derived family map assigns to a package other than foundation. */
export function familyComponentNames(familiesJson: string): Set<string> {
  const { packages } = JSON.parse(familiesJson) as {
    packages: Record<string, { components: string[] }>;
  };
  return new Set(
    Object.entries(packages)
      .filter(([name]) => name !== 'foundation')
      .flatMap(([, entry]) => entry.components),
  );
}

/**
 * Why `specifier`, written in `importer`, is not allowed in a foundation module, or `undefined`
 * when it is. A bare specifier other than Cinder's is a dependency, which `package.json` and
 * `check-installed-dependencies` already govern.
 */
export function foundationImportViolation(
  specifier: string,
  importer: string,
  foundationRoot: string,
  componentNames: ReadonlySet<string>,
): string | undefined {
  if (specifier === CINDER_PACKAGE || specifier.startsWith(`${CINDER_PACKAGE}/`)) {
    return 'imports Cinder, which depends on foundation';
  }
  if (!specifier.startsWith('.')) return undefined;
  const resolved = resolve(dirname(importer), specifier);
  const inside = relative(foundationRoot, resolved);
  if (inside === '..' || inside.startsWith(`..${sep}`)) {
    return 'reaches outside the foundation workspace';
  }
  const segments = resolved.split(sep);
  for (let index = 0; index < segments.length - 1; index += 1) {
    const name = segments[index + 1];
    if (segments[index] === 'components' && name !== undefined && componentNames.has(name)) {
      return `imports the ${name} family`;
    }
  }
  return undefined;
}

/**
 * The module specifiers a source file loads. A script or component is parsed, so a specifier
 * named in a comment is not one; a stylesheet's `@import`s are read with its comments removed.
 */
function sourceSpecifiers(file: string, content: string): string[] {
  if (file.endsWith('.css')) return importSpecifiers(content.replace(/\/\*[\s\S]*?\*\//g, ''));
  return collectAllSpecifiers(content, file)
    .filter((parsed) => parsed.isLiteral)
    .map((parsed) => parsed.specifier);
}

/** Every disallowed import in the non-test source files under `<foundationRoot>/src`. */
export async function findFoundationImportViolations(
  foundationRoot: string = defaultFoundationRoot,
  familiesPath: string = defaultFamiliesPath,
): Promise<FoundationImportViolation[]> {
  const componentNames = familyComponentNames(readFileSync(familiesPath, 'utf8'));
  const sourceRoot = resolve(foundationRoot, 'src');
  const violations: FoundationImportViolation[] = [];
  for await (const path of new Glob('**/*').scan({ cwd: sourceRoot })) {
    if (!SOURCE_FILE.test(path) || isTestFile(path)) continue;
    const file = resolve(sourceRoot, path);
    for (const specifier of sourceSpecifiers(file, await Bun.file(file).text())) {
      const reason = foundationImportViolation(specifier, file, foundationRoot, componentNames);
      if (reason !== undefined) {
        violations.push({ filePath: relative(foundationRoot, file), specifier, reason });
      }
    }
  }
  return violations.toSorted((first, second) => first.filePath.localeCompare(second.filePath));
}

async function main(): Promise<void> {
  const violations = await findFoundationImportViolations();
  if (violations.length === 0) {
    process.stdout.write('check-foundation-imports — OK (foundation imports no family).\n');
    return;
  }
  process.stderr.write(
    'check-foundation-imports — foundation must not import a family or Cinder.\n' +
      'Move the shared code into foundation, or move the importing module out of it.\n\n',
  );
  for (const violation of violations) {
    process.stderr.write(`  ${violation.filePath}: "${violation.specifier}" ${violation.reason}\n`);
  }
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-foundation-imports failed:', error);
    process.exit(1);
  });
}
