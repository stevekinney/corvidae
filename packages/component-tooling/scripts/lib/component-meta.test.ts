import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

import Ajv from 'ajv/dist/2020.js';

import {
  buildComponentMetaSchema,
  COMPONENT_META_SCHEMA_PATH,
  COMPONENT_PACKAGE_ROOTS,
  componentsRootOf,
  declaredComponents,
  metaPath,
  parseComponentMeta,
  readComponentMeta,
} from './component-meta.ts';

const components = COMPONENT_PACKAGE_ROOTS.flatMap(declaredComponents);

describe('authored component metadata', () => {
  // The generators read no directory to find a component: a family's come from `families.json`,
  // any other package's from its `package.json`. The tree is read here, once, to hold both to it.
  test('declares exactly the component directories the tree holds', () => {
    const drift: string[] = [];
    for (const root of COMPONENT_PACKAGE_ROOTS) {
      const componentsRoot = componentsRootOf(root);
      const held = existsSync(componentsRoot)
        ? readdirSync(componentsRoot, { withFileTypes: true })
            .filter(
              (entry) =>
                entry.isDirectory() &&
                !entry.name.startsWith('_') &&
                entry.name !== 'icons' &&
                existsSync(join(componentsRoot, entry.name, `${entry.name}.svelte`)),
            )
            .map((entry) => entry.name)
            .toSorted()
        : [];
      const declared = declaredComponents(root).map((component) => component.id);
      if (JSON.stringify(held) !== JSON.stringify(declared)) {
        drift.push(`${root}: tree ${held.join(',')} declared ${declared.join(',')}`);
      }
    }
    expect(drift).toEqual([]);
  });

  test('a declared component with no source is a stale declaration', () => {
    const root = mkdtempSync(join(tmpdir(), 'declared-components-'));
    try {
      mkdirSync(join(root, 'src', 'components'), { recursive: true });
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ name: '@lostgradient/fixture', components: ['ghost'] }),
      );
      expect(() => declaredComponents(root)).toThrow(/declares the component "ghost"/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('finds the components of every component package', () => {
    const packages = new Set(components.map((component) => component.packageRoot));
    // Each of Cinder's family workspaces, chat, editor and terminal: core holds no component.
    const withComponents = COMPONENT_PACKAGE_ROOTS.filter(
      (root) => declaredComponents(root).length > 0,
    );
    expect(packages).toEqual(new Set(withComponents));
    expect(withComponents.length).toBe(COMPONENT_PACKAGE_ROOTS.length - 1);
    expect(packages.size).toBeGreaterThanOrEqual(4);
    expect(components.length).toBeGreaterThan(200);
  });

  test('every component directory has a <name>.meta.json that validates against its $schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: true });
    const validators = new Map<string, ReturnType<typeof ajv.compile>>();
    const failures: string[] = [];
    for (const { id, directory } of components) {
      const file = metaPath(directory, id);
      let value: Record<string, unknown>;
      try {
        value = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        failures.push(`${file}: ${(error as Error).message}`);
        continue;
      }
      const schemaPath = resolve(dirname(file), String(value['$schema']));
      let validate = validators.get(schemaPath);
      if (validate === undefined) {
        validate = ajv.compile(JSON.parse(readFileSync(schemaPath, 'utf8')));
        validators.set(schemaPath, validate);
      }
      if (!validate(value)) failures.push(`${file}: ${ajv.errorsText(validate.errors)}`);
      const read = readComponentMeta(directory, id);
      if (!read.ok) failures.push(`${file}: ${read.error.reason}`);
    }
    expect(failures).toEqual([]);
    expect([...validators.keys()]).toEqual([COMPONENT_META_SCHEMA_PATH]);
  });

  // Six part files outside the component directories (`toolbar/toolbar-group.svelte`, the
  // underscore-private `_radio`, `_timeline-item`, `_tree-expand-all` and `_tree-select-all`)
  // carried @cinder tags too. No generator reads them, but they are authored metadata like the
  // rest, so every meta.json in the four packages is held to the same schema.
  test('every meta.json in the four packages, part files included, validates against its $schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: true });
    const validate = ajv.compile(JSON.parse(readFileSync(COMPONENT_META_SCHEMA_PATH, 'utf8')));
    // Core holds no component directory, so it has no meta.json to read.
    const packagesWithComponents = COMPONENT_PACKAGE_ROOTS.filter(
      (root) => declaredComponents(root).length > 0,
    );
    const files = packagesWithComponents.flatMap((root) =>
      readdirSync(componentsRootOf(root), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.meta.json'))
        .map((entry) => join(entry.parentPath, entry.name)),
    );
    expect(files.length).toBeGreaterThan(components.length);
    const failures = files.flatMap((file) => {
      const value: Record<string, unknown> = JSON.parse(readFileSync(file, 'utf8'));
      const schemaPath = resolve(dirname(file), String(value['$schema']));
      if (schemaPath !== COMPONENT_META_SCHEMA_PATH) return [`${file}: $schema is ${schemaPath}`];
      return validate(value) ? [] : [`${file}: ${ajv.errorsText(validate.errors)}`];
    });
    expect(failures).toEqual([]);
  });

  test('the committed schema is the one manifest.meta.ts derives', () => {
    expect(JSON.parse(readFileSync(COMPONENT_META_SCHEMA_PATH, 'utf8'))).toEqual(
      buildComponentMetaSchema(),
    );
  });

  test('the reader rejects what the schema rejects', () => {
    const valid = {
      $schema: '../../schemas/component-meta.schema.json',
      category: 'action',
      status: 'stable',
      purpose: 'A fixture.',
      tags: [],
      useWhen: [],
      avoidWhen: [{ reason: 'Never.', alternative: 'button' }],
      related: ['button'],
    };
    expect(parseComponentMeta(valid, 'fixture', 'fixture.meta.json').ok).toBe(true);
    for (const invalid of [
      { ...valid, category: 'gadget' },
      { ...valid, status: 'retired' },
      { ...valid, purpose: 'x'.repeat(201) },
      { ...valid, related: ['NotKebab'] },
      { ...valid, avoidWhen: [{ reason: 'Never.', alternative: 'Not Kebab' }] },
      { ...valid, a11y: { keyboard: [{ keys: 'Enter' }] } },
      { ...valid, compound: { parts: [] } },
      { ...valid, unexpected: true },
      { ...valid, unhydratedExemptions: [] },
      { ...valid, unhydratedExemptions: [{ rule: 'content-in-html' }] },
      { ...valid, unhydratedExemptions: [{ rule: 'content-in-html', reason: '' }] },
      { ...valid, unhydratedExemptions: [{ rule: 'no-such-rule', reason: 'Never.' }] },
    ]) {
      const result = parseComponentMeta(invalid, 'fixture', 'fixture.meta.json');
      expect(result.ok).toBe(false);
    }
    const exempted = {
      ...valid,
      unhydratedExemptions: [{ rule: 'content-in-html', reason: 'Closed content is not drawn.' }],
    };
    expect(parseComponentMeta(exempted, 'fixture', 'fixture.meta.json').ok).toBe(true);
  });
});
