import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { cssImportOrder, familyPackages } from './css-import-order.ts';
import { barrelDirectories, ROOT_EXPORT_ORDER_PATH } from './generate-root-registries.ts';
import { discoverCinderComponentDirectories } from './lib/component-families.ts';

const packageRoot = join(import.meta.dir, '../../../components/core');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the root barrel’s CSS evaluation order', () => {
  // `components.css` is the same cascade for an application that loads the stylesheets itself, so a
  // component's rules have to come after the rules of every component it renders or borrows from.
  // Importing the root gets this from module evaluation; the recorded order has to state it.
  test('components.css lists each component after every stylesheet it builds on', () => {
    const order: string[] = JSON.parse(
      readFileSync(join(packageRoot, 'src/styles/components-css-order.json'), 'utf8'),
    );
    const position = new Map(order.map((path, index) => [basename(path), index]));
    const packages = familyPackages(packageRoot);
    const early: string[] = [];
    for (const { name, directory } of discoverCinderComponentDirectories()) {
      const own = position.get(`${name}.css`);
      const component = join(directory, `${name}.svelte`);
      if (own === undefined || !existsSync(component)) continue;
      for (const path of cssImportOrder(component, packages)) {
        const other = position.get(basename(path));
        if (other !== undefined && other > own) early.push(`${name}.css before ${basename(path)}`);
      }
    }
    expect(position.size).toBeGreaterThan(200);
    expect(early).toEqual([]);
  });

  test('evaluates the recorded barrels in the recorded order', () => {
    const recorded: string[] = JSON.parse(readFileSync(ROOT_EXPORT_ORDER_PATH, 'utf8'));
    const index = readFileSync(join(packageRoot, 'src', 'index.ts'), 'utf8');
    const evaluated = [
      ...new Set(
        [
          ...index.matchAll(
            /^export \{[^}]*\} from '(?:\.|@lostgradient\/[^/]+)\/components\/([^/]+)\/index\.ts';$/gm,
          ),
        ].map((match) => match[1] ?? ''),
      ),
    ];
    const recordedSet = new Set(recorded);
    expect(evaluated.filter((name) => recordedSet.has(name))).toEqual(
      recorded.filter((name) => evaluated.includes(name)),
    );
  });
});

describe('barrelDirectories', () => {
  test('places a component the recorded order lacks after its alphabetical predecessor', () => {
    const root = mkdtempSync(join(tmpdir(), 'barrel-order-'));
    roots.push(root);
    for (const name of ['alpha', 'beta', 'gamma', 'delta', 'aardvark']) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, 'index.ts'), 'export default 1;\n');
    }
    // `aardvark` has no predecessor and goes first; `beta` follows `alpha`, and `delta` follows
    // `beta`. The recorded `gamma` before `alpha` stands, and the removed entry is ignored.
    expect(barrelDirectories(root, ['gamma', 'alpha', 'removed'])).toEqual([
      'aardvark',
      'gamma',
      'alpha',
      'beta',
      'delta',
    ]);
  });
});
