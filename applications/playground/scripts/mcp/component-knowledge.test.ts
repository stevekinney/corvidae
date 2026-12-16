import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ComponentKnowledge } from './component-knowledge.ts';
import { componentKnowledge } from './component-packages.ts';
import { knowledgeAssetPath, knowledgeAssetSchema } from './knowledge-asset.ts';
import { writeKnowledgeAssets } from './write-knowledge-assets.ts';

const component = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: id,
  exportName: id,
  import: '@example/package',
  category: 'action',
  status: 'stable',
  purpose: `The ${id}.`,
  tags: [],
  useWhen: [],
  avoidWhen: [],
  related: [],
  hasExamples: false,
  hasConstraints: false,
  ...overrides,
});

describe('ComponentKnowledge', () => {
  test('refuses a component id that two packages share, since it would name neither', () => {
    const manifest = { overlapFamilies: {}, components: [component('card')] };
    expect(
      () =>
        new ComponentKnowledge([
          { name: 'one', version: '1.0.0', manifest },
          { name: 'two', version: '2.0.0', manifest },
        ]),
    ).toThrow('two packages');
  });

  test('names each component with its own package, version and import specifier', () => {
    const knowledge = new ComponentKnowledge([
      {
        name: 'one',
        version: '1.0.0',
        manifest: { overlapFamilies: {}, components: [component('card')] },
      },
      {
        name: 'two',
        version: '2.0.0',
        manifest: { overlapFamilies: {}, components: [component('panel', { import: 'two' })] },
      },
    ]);
    expect(knowledge.find('card')).toMatchObject({ package: 'one', version: '1.0.0' });
    expect(knowledge.find('panel')).toMatchObject({
      package: 'two',
      version: '2.0.0',
      importSpecifier: 'two',
    });
  });

  test('finds a component by id, name or export name, and not by anything else', () => {
    const knowledge = componentKnowledge();
    const button = knowledge.find('button');
    expect(button?.id).toBe('button');
    expect(knowledge.find('Button')).toBe(button);
    expect(knowledge.find(' BUTTON ')).toBe(button);
    expect(knowledge.find('no-such-component')).toBeUndefined();
  });

  test('ranks an exact id above a looser mention, and cuts the list at the limit', () => {
    const knowledge = componentKnowledge();
    const hits = knowledge.search('button', { limit: 3 });
    expect(hits).toHaveLength(3);
    expect(hits[0]?.id).toBe('button');
    expect(hits[0]?.matched).toContain('exact');
    expect(knowledge.search('!!!')).toEqual([]);
  });

  test('suggests the nearest ids to a misspelling first', () => {
    expect(componentKnowledge().suggest('buton')[0]).toBe('button');
  });
});

describe('the knowledge assets the build writes', () => {
  test('give every component of every package a detail the tools can read', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cinder-knowledge-assets-'));
    try {
      const written = new Set(await writeKnowledgeAssets(directory));
      const knowledge = componentKnowledge();
      for (const { package: packageName, id } of knowledge.components) {
        const path = knowledgeAssetPath(packageName, id);
        expect(written.has(path)).toBe(true);
        const asset = knowledgeAssetSchema.parse(
          JSON.parse(await readFile(join(directory, path), 'utf8')),
        );
        expect(Object.keys(asset.props).length).toBeGreaterThan(0);
        // A relative `$schema` names a file in this repository, which no reader needs.
        for (const document of [asset.props, asset.constraints ?? {}]) {
          const reference = Object.hasOwn(document, '$schema') ? document['$schema'] : undefined;
          expect(
            reference === undefined || (typeof reference === 'string' && URL.canParse(reference)),
          ).toBe(true);
        }
      }
      expect(written.size).toBe(knowledge.components.length);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
