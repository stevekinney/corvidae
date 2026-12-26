/**
 * Loupe UI-125 (small input text makes the page zoom): a field you type or choose in is at least
 * 16px on a touch screen, below which iOS zooms the page when the field takes focus. Foundation
 * sets one private floor, `--_cinder-field-text-floor`: nothing at a fine pointer, 16px under
 * `(pointer: coarse)`. Each field reads it as `max(<floor>, <its own size>)`. These pin both
 * halves, which the package claim in `components/foundation/rules.meta.json` cites. The media
 * query cannot be evaluated here, so they read the parsed stylesheet.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';
import { parse, type AtRule, type Declaration } from 'postcss';

const FLOOR = '--_cinder-field-text-floor';
/** The controls the UI-125 claim in `components/foundation/rules.meta.json` names. */
const PINNED_CONTROLS = ['input', 'textarea', 'duration-field', 'select', 'combobox'];
/**
 * The components that set the floor back to nothing. Each must hold no element iOS zooms into:
 * Tabs' collapsed picker is always a Select with `presentation="listbox"`, whose trigger is a button.
 */
const FLOOR_RESETS = ['tabs'];

function read(path: string): string {
  return readFileSync(fileURLToPath(path), 'utf8');
}

/** The floor's value, by the media query it sits in (`none` for the unconditional one). */
function floorDeclarations(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const foundation = read(import.meta.resolve('@lostgradient/foundation/foundation.css'));
  parse(foundation).walkDecls(FLOOR, (declaration: Declaration) => {
    const media = declaration.parent?.parent;
    const key =
      media?.type === 'atrule' ? `@${(media as AtRule).name} ${(media as AtRule).params}` : 'none';
    found.set(key, [...(found.get(key) ?? []), declaration.value]);
  });
  return found;
}

/** Every component workspace's `src/components`: core's and each extracted family's. */
const workspacesDirectory = fileURLToPath(new URL('../../../', import.meta.url));
const componentsDirectories = readdirSync(workspacesDirectory)
  // The examples workspace holds each component's examples and tests, not its stylesheet.
  .filter((workspace) => workspace !== 'examples')
  .map((workspace) => join(workspacesDirectory, workspace, 'src', 'components'))
  .filter((directory) => existsSync(directory));

/** The component directories of every package, as `[directory, name]`. */
function componentDirectories(): Array<readonly [string, string]> {
  return componentsDirectories.flatMap((directory) =>
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => [directory, entry.name] as const),
  );
}

// A control can split its own styles among several files, which its component file imports. Styles
// imported from a different component must not satisfy this control's text-size claim.
function controlStyles(directory: string, name: string): string {
  const component = join(directory, name, `${name}.svelte`);
  if (!existsSync(component)) return '';
  const imports = readFileSync(component, 'utf8').matchAll(
    /^\s*import '\.\/([a-z][a-z0-9-]*\.css)';$/gm,
  );
  return [...imports]
    .map((match) => readFileSync(join(directory, name, match[1]!), 'utf8'))
    .join('\n');
}

/** The component stylesheets that read the floor, by component id. */
function readers(): Map<string, string> {
  const found = new Map<string, string>();
  for (const [directory, name] of componentDirectories()) {
    const css = controlStyles(directory, name);
    if (css.includes(FLOOR)) found.set(name, css);
  }
  return found;
}

describe('the field text floor (UI-125)', () => {
  test('is 0px at a fine pointer and 1rem (16px) under a coarse one, and nowhere else', () => {
    expect(floorDeclarations()).toEqual(
      new Map([
        ['none', ['0px']],
        ['@media (pointer: coarse)', ['1rem']],
      ]),
    );
  });

  test('the claim names exactly the controls this test pins, and no other component', () => {
    const rules: { id: string; note: string }[] = JSON.parse(
      readFileSync(new URL('../../../foundation/rules.meta.json', import.meta.url), 'utf8'),
    ).rules;
    const claim = rules.find((rule) => rule.id === 'UI-125')!;
    const pascal = (id: string) =>
      id
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('');
    const named = componentDirectories()
      .map(([, name]) => name)
      .filter((name) => !name.startsWith('_'))
      .filter((id) => new RegExp(`\\b${pascal(id)}\\b`).test(claim.note));
    expect(named.toSorted()).toEqual([...PINNED_CONTROLS].toSorted());
  });

  test('every text-entry control that reads it keeps its own size when larger', () => {
    const controls = readers();
    // The claim names these; a control that drops the floor loses the coarse-pointer 16px.
    for (const id of PINNED_CONTROLS) {
      expect(controls.has(id)).toBe(true);
    }
    // A read is `max(<floor>, <token>)`, or, last, `max(<token or 1em>, <floor>)`: a control that
    // inherits its row's size (the inline Select, tree items) says `1em`.
    // `field-text-floor-sweep.slow.test.ts` covers every text-entry rule.
    const resets: string[] = [];
    for (const [id, css] of controls) {
      const uses = [...css.matchAll(new RegExp(`${FLOOR}[^;]*;`, 'g'))].map((match) => match[0]);
      const reads = uses.filter((use) => use !== `${FLOOR}: 0px;`);
      if (reads.length < uses.length) resets.push(id);
      for (const read of reads) {
        expect(read, `${id} reads the floor`).toMatch(
          /^--_cinder-field-text-floor(?:, 0px\), var\(--cinder-text-[a-z0-9-]+\)|\))\);$/,
        );
      }
    }
    expect(resets.toSorted()).toEqual(FLOOR_RESETS);
  });
});
