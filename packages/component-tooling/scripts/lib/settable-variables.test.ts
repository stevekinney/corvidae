import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import Ajv from 'ajv/dist/2020.js';

import {
  buildComponentMetaSchema,
  parseComponentMeta,
  readComponentMeta,
} from './component-meta.ts';
import { parseSettableVariables } from './settable-variables.ts';

const component = {
  $schema: '../../schemas/component-meta.schema.json',
  category: 'action',
  status: 'stable',
  purpose: 'A fixture.',
  tags: [],
  useWhen: [],
  avoidWhen: [],
  related: [],
};

const inset = {
  name: '--cinder-fixture-inline-inset',
  description: 'How far the rows keep their content from the list edges.',
};

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A component directory with its metadata and a stylesheet. */
function componentWith(settableVariables: unknown, css: string): string {
  const root = mkdtempSync(join(tmpdir(), 'cinder-settable-variables-'));
  directories.push(root);
  const directory = join(root, 'fixture');
  mkdirSync(directory);
  writeFileSync(
    join(directory, 'fixture.meta.json'),
    JSON.stringify({ ...component, settableVariables }),
  );
  writeFileSync(join(directory, 'fixture.css'), css);
  return directory;
}

describe('the metadata schema and the reader accept and reject the same lists', () => {
  const validate = new Ajv({ allErrors: true, strict: true }).compile(buildComponentMetaSchema());

  test('accepts a list of named, described variables, and a component with none', () => {
    expect(validate({ ...component, settableVariables: [inset] })).toBe(true);
    expect(validate(component)).toBe(true);
    const parsed = parseComponentMeta(
      { ...component, settableVariables: [inset] },
      'fixture',
      'fixture.meta.json',
    );
    expect(parsed.ok && parsed.metadata.settableVariables).toEqual([inset]);
  });

  test.each([
    { row: 'an empty list', value: [] },
    { row: 'a name that is not a Cinder custom property', value: [{ ...inset, name: '--other' }] },
    { row: 'a name with no custom property dashes', value: [{ ...inset, name: 'inline-inset' }] },
    { row: 'a missing description', value: [{ name: inset.name }] },
    { row: 'an empty description', value: [{ ...inset, description: '' }] },
    { row: 'a field the entry does not have', value: [{ ...inset, default: '1rem' }] },
  ])('rejects $row', ({ value }) => {
    const meta = { ...component, settableVariables: value };
    expect(validate(meta)).toBe(false);
    expect(parseComponentMeta(meta, 'fixture', 'fixture.meta.json').ok).toBe(false);
  });

  test('the reader also rejects a name listed twice', () => {
    expect(parseSettableVariables([inset, inset], 'settableVariables')).toContain('twice');
  });
});

describe('a listed variable must be one the component’s own stylesheet reads', () => {
  const reading = `.fixture { padding-inline: var(--cinder-fixture-inline-inset, var(--cinder-space-3)); }`;

  test('passes a variable the stylesheet reads with a fallback', () => {
    const directory = componentWith([inset], reading);
    expect(readComponentMeta(directory, 'fixture').ok).toBe(true);
  });

  test('fails a variable the stylesheet never reads, naming the file and the variable', () => {
    const directory = componentWith([inset], `.fixture { padding-inline: var(--cinder-space-3); }`);
    const result = readComponentMeta(directory, 'fixture');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.file).toBe(join(directory, 'fixture.meta.json'));
    expect(result.error.reason).toContain('--cinder-fixture-inline-inset');
  });

  test('a comment or a declaration of the name is not a read, and a longer name is not the name', () => {
    for (const css of [
      `/* --cinder-fixture-inline-inset is how far rows sit from the edge. */ .fixture { color: red; }`,
      `.fixture { --cinder-fixture-inline-inset: 1rem; }`,
      `.fixture { padding: var(--cinder-fixture-inline-inset-end, 0); }`,
    ]) {
      expect(readComponentMeta(componentWith([inset], css), 'fixture').ok).toBe(false);
    }
  });

  test('a component that lists nothing needs no stylesheet to read', () => {
    const directory = componentWith(undefined, '.fixture { color: red; }');
    expect(readComponentMeta(directory, 'fixture').ok).toBe(true);
  });
});
