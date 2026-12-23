import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { planRootRegistries, ROOT_REGISTRIES_COMMAND } from './generate-root-registries.ts';

import { familyPackageRoots } from './lib/component-families.ts';

const packageRoot = join(import.meta.dir, '../../../components/core');
/** The repository's family workspaces, which a copy of core's `src` names by package. */
const families = familyPackageRoots(packageRoot);
const INDEX = join('src', 'index.ts');
const COMPONENTS_CSS = join('src', 'styles', 'components.css');
const CSS_ORDER = join('src', 'styles', 'components-css-order.json');

const copies: string[] = [];

/** A copy of the package's `src` TypeScript, CSS and cascade order, the inputs the generator reads. */
function copyPackage(): string {
  const root = mkdtempSync(join(tmpdir(), 'cinder-root-registries-'));
  copies.push(root);
  cpSync(join(packageRoot, 'src'), join(root, 'src'), {
    recursive: true,
    filter: (source) =>
      !source.endsWith('.test.ts') &&
      (!/\.[a-z]+$/.test(source) ||
        source.endsWith('.ts') ||
        source.endsWith('.css') ||
        source.endsWith('components-css-order.json')),
  });
  return root;
}

/** Places a stylesheet in a copy's cascade order, among the component stylesheets by path. */
function placeStylesheet(root: string, path: string): void {
  const order = JSON.parse(read(root, CSS_ORDER)) as string[];
  const index = order.findIndex(
    (entry) => entry.startsWith('../components/') && compareCodeUnits(entry, path) > 0,
  );
  order.splice(index === -1 ? order.length : index, 0, path);
  writeFileSync(join(root, CSS_ORDER), `${JSON.stringify(order, null, 2)}\n`);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A minimal component directory, as `create-component.ts` would scaffold its barrel. */
function addComponent(root: string, name: string, pascal: string): void {
  const directory = join(root, 'src', 'components', name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'index.ts'),
    [
      `import './${name}.css';`,
      `import ${pascal} from './${name}.svelte';`,
      '',
      `export default ${pascal};`,
      `export type { ${pascal}Props } from './${name}.types.ts';`,
      `export { ${pascal} };`,
      '',
    ].join('\n'),
  );
  writeFileSync(join(directory, `${name}.css`), `.${name} {\n  display: block;\n}\n`);
  placeStylesheet(root, `../components/${name}/${name}.css`);
}

function read(root: string, file: string): string {
  return readFileSync(join(root, file), 'utf8');
}

/** The lines `after` adds to `before`, asserting it removes or reorders none of them. */
function addedLines(before: string, after: string): string[] {
  const original = before.split('\n');
  const added: string[] = [];
  let cursor = 0;
  for (const line of after.split('\n')) {
    if (cursor < original.length && line === original[cursor]) cursor += 1;
    else added.push(line);
  }
  expect(cursor).toBe(original.length);
  return added.filter((line) => line.trim() !== '');
}

let alpha: string;
let beta: string;

beforeAll(() => {
  alpha = copyPackage();
  beta = copyPackage();
});

afterAll(() => {
  for (const root of copies.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('root registries', () => {
  test('the checked-in src/index.ts and src/styles/components.css are current', async () => {
    const { issues } = await planRootRegistries(packageRoot);
    expect(issues).toEqual([]);
  });

  test('two components added in parallel each change the registries only by regeneration', async () => {
    const baseIndex = read(alpha, INDEX);
    const baseCss = read(alpha, COMPONENTS_CSS);
    addComponent(alpha, 'drift-alpha', 'DriftAlpha');
    addComponent(beta, 'zz-drift-beta', 'ZzDriftBeta');

    // A component directory the registries do not list yet is drift that `--check` reports.
    for (const [root, name, pascal] of [
      [alpha, 'drift-alpha', 'DriftAlpha'],
      [beta, 'zz-drift-beta', 'ZzDriftBeta'],
    ] as const) {
      const { issues, write } = await planRootRegistries(root, families);
      expect(issues.map((issue) => issue.file).toSorted()).toEqual(
        [INDEX, COMPONENTS_CSS].toSorted(),
      );
      expect(issues[0]?.reason).toContain(ROOT_REGISTRIES_COMMAND);
      const written = write();
      expect(written.toSorted()).toEqual([INDEX, COMPONENTS_CSS].toSorted());
      const fresh = await planRootRegistries(root, families);
      expect(fresh.issues).toEqual([]);
      expect(addedLines(baseIndex, read(root, INDEX))).toEqual([
        `export { default as ${pascal} } from './components/${name}/index.ts';`,
        `export type { ${pascal}Props } from './components/${name}/index.ts';`,
      ]);
      expect(addedLines(baseCss, read(root, COMPONENTS_CSS))).toEqual([
        `@import '../components/${name}/${name}.css';`,
      ]);
    }
  });

  test('a registry hand-edited out of step with the component directories fails the check', async () => {
    const root = copyPackage();
    const index = read(root, INDEX);
    const line =
      "export { default as Tooltip } from '@lostgradient/tooltip/components/tooltip/index.ts';\n";
    expect(index).toContain(line);
    writeFileSync(join(root, INDEX), index.replace(line, ''));
    const css = read(root, COMPONENTS_CSS);
    const tooltip = "@import '@lostgradient/tooltip/components/tooltip/tooltip.css';\n";
    expect(css).toContain(tooltip);
    // The region's first import, whichever package holds it.
    const regionStart = css.indexOf('*/', css.indexOf('<generated:component-imports>')) + 3;
    const first = css.slice(regionStart, css.indexOf('\n', regionStart) + 1);
    expect(first).toStartWith('@import ');
    writeFileSync(
      join(root, COMPONENTS_CSS),
      css.replace(tooltip, '').replace(first, tooltip + first),
    );

    const { issues, write } = await planRootRegistries(root, families);
    expect(issues.map((issue) => issue.file).toSorted()).toEqual(
      [INDEX, COMPONENTS_CSS].toSorted(),
    );
    write();
    expect(read(root, INDEX)).toBe(index);
    expect(read(root, COMPONENTS_CSS)).toBe(css);
  });

  test('a component stylesheet the cascade order does not place fails generation', async () => {
    const root = copyPackage();
    addComponent(root, 'unplaced', 'Unplaced');
    const order = JSON.parse(read(root, CSS_ORDER)) as string[];
    writeFileSync(
      join(root, CSS_ORDER),
      JSON.stringify(order.filter((path) => path !== '../components/unplaced/unplaced.css')),
    );
    expect(await throwingRejectionOf(planRootRegistries(root, families))).toThrow(
      'does not place ../components/unplaced/unplaced.css',
    );
  });

  test('every shared partial precedes every component stylesheet', () => {
    const imports = [...read(packageRoot, COMPONENTS_CSS).matchAll(/^@import '([^']+)';$/gm)].map(
      (match) => match[1] ?? '',
    );
    const lastPartial = imports.findLastIndex((path) =>
      path.startsWith('@lostgradient/foundation/components/_'),
    );
    const firstComponent = imports.findIndex((path) =>
      /\/components\/[^/]+\/[^/]+\.css$/.test(path),
    );
    expect(lastPartial).toBeGreaterThanOrEqual(0);
    expect(firstComponent).toBeGreaterThan(lastPartial);
  });
});
