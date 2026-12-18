import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  ARCHETYPES_DIRECTORY,
  buildGuidance,
  GUIDANCE_DOCUMENT_PATHS,
} from './generate-guidance.ts';

const CINDER_ROOT = join(import.meta.dir, '../../../components/core');

const fixtures: string[] = [];
afterEach(() => {
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A copy of Cinder's guidance sources, in a package root of its own. */
function copyOfCinderGuidance(): string {
  const root = mkdtempSync(join(tmpdir(), 'cinder-guidance-'));
  fixtures.push(root);
  for (const path of [...Object.values(GUIDANCE_DOCUMENT_PATHS), ARCHETYPES_DIRECTORY]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(CINDER_ROOT, path), join(root, path), { recursive: true });
  }
  return root;
}

describe('the guidance Cinder ships as ./guidance', () => {
  test('carries every guidance document and archetype page verbatim', () => {
    const guidance = buildGuidance(CINDER_ROOT);
    for (const [name, path] of Object.entries(GUIDANCE_DOCUMENT_PATHS)) {
      expect(Reflect.get(guidance.documents, name)).toBe(
        readFileSync(join(CINDER_ROOT, path), 'utf8'),
      );
    }
    const pages = readdirSync(join(CINDER_ROOT, ARCHETYPES_DIRECTORY)).filter((file) =>
      file.endsWith('.html'),
    );
    expect(pages.length).toBeGreaterThan(0);
    expect(Object.keys(guidance.archetypes)).toEqual(pages.toSorted());
    for (const page of pages) {
      expect(guidance.archetypes[page]).toBe(
        readFileSync(join(CINDER_ROOT, ARCHETYPES_DIRECTORY, page), 'utf8'),
      );
    }
  });

  test('changes at exactly the sentence a document changes', async () => {
    const root = copyOfCinderGuidance();
    const path = join(root, GUIDANCE_DOCUMENT_PATHS['interface-guide']);
    const original = readFileSync(path, 'utf8');
    const sentence = original.match(/[A-Z][^.\n]*\./)?.[0];
    expect(sentence).toBeString();
    const changed = original.replace(sentence!, 'A sentence the authors changed.');
    await Bun.write(path, changed);

    const before = buildGuidance(CINDER_ROOT);
    const after = buildGuidance(root);
    expect(after.documents['interface-guide']).toBe(changed);
    expect({ ...after.documents, 'interface-guide': original }).toEqual(before.documents);
    expect(after.archetypes).toEqual(before.archetypes);
  });

  test('refuses a package missing a guidance document, naming it', () => {
    const root = copyOfCinderGuidance();
    rmSync(join(root, GUIDANCE_DOCUMENT_PATHS.recipe));
    expect(() => buildGuidance(root)).toThrow(GUIDANCE_DOCUMENT_PATHS.recipe);
  });

  test('refuses a package whose archetype directory holds no page', () => {
    const root = copyOfCinderGuidance();
    for (const file of readdirSync(join(root, ARCHETYPES_DIRECTORY))) {
      if (file.endsWith('.html')) rmSync(join(root, ARCHETYPES_DIRECTORY, file));
    }
    expect(() => buildGuidance(root)).toThrow('holds no page archetype');
  });
});
