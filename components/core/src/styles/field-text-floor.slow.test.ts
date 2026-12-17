/**
 * Loupe UI-125 (small input text makes the page zoom): a field you type or choose in is at least
 * 16px on a touch screen, below which iOS zooms the page when the field takes focus. Foundation
 * sets one private floor, `--_cinder-field-text-floor`: nothing at a fine pointer, 16px under
 * `(pointer: coarse)`. Each field reads it as `max(<floor>, <its own size>)`. These pin both
 * halves, which the package claim in `components/foundation/rules.meta.json` cites. The media
 * query cannot be evaluated here, so they read the parsed stylesheet.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';
import { parse, type AtRule, type Declaration } from 'postcss';

const FLOOR = '--_cinder-field-text-floor';
/** The controls the UI-125 claim in `components/foundation/rules.meta.json` names. */
const PINNED_CONTROLS = ['input', 'textarea', 'duration-field', 'select', 'combobox'];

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

const componentsDirectory = new URL('../components/', import.meta.url);

/** The component stylesheets that read the floor, by component id. */
function readers(): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(componentsDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = new URL(`${entry.name}/${entry.name}.css`, componentsDirectory);
    let css: string;
    try {
      css = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    if (css.includes(FLOOR)) found.set(entry.name, css);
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
    const named = readdirSync(componentsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
      .map((entry) => entry.name)
      .filter((id) => new RegExp(`\\b${pascal(id)}\\b`).test(claim.note));
    expect(named.toSorted()).toEqual([...PINNED_CONTROLS].toSorted());
  });

  test('every text-entry control that reads it keeps its own size when larger', () => {
    const controls = readers();
    // The claim names these; a control that drops the floor loses the coarse-pointer 16px.
    for (const id of PINNED_CONTROLS) {
      expect(controls.has(id)).toBe(true);
    }
    for (const [id, css] of controls) {
      const reads = [...css.matchAll(new RegExp(`${FLOOR}[^;]*;`, 'g'))].map((match) => match[0]);
      for (const read of reads) {
        expect(read, `${id} reads the floor`).toMatch(
          /^--_cinder-field-text-floor, 0px\), var\(--cinder-text-[a-z0-9-]+\)\);$/,
        );
      }
    }
  });
});
