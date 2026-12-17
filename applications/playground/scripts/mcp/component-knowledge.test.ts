import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { rejectionOf } from '@lostgradient/testing';

import { ComponentKnowledge } from './component-knowledge.ts';
import { COMPONENT_SOURCES, componentKnowledge } from './component-packages.ts';
import {
  GUIDANCE_INDEX_PATH,
  guidanceIndexSchema,
  guidanceTopicPath,
  TOKENS_PATH,
  tokensDocumentSchema,
} from './guidance-asset.ts';
import {
  KNOWLEDGE_PACKAGES_PATH,
  knowledgeAssetPath,
  knowledgeAssetSchema,
  knowledgePackagesSchema,
} from './knowledge-asset.ts';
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

const source = (name: string, ...components: ReturnType<typeof component>[]) => ({
  name,
  manifest: { overlapFamilies: {}, components },
});

describe('ComponentKnowledge', () => {
  test('refuses a component id that two packages share, since it would name neither', () => {
    expect(
      () =>
        new ComponentKnowledge([
          source('one', component('card')),
          source('two', component('card')),
        ]),
    ).toThrow('two packages');
  });

  test('names each component with its own package and import specifier', () => {
    const knowledge = new ComponentKnowledge([
      source('one', component('card')),
      source('two', component('panel', { import: 'two' })),
    ]);
    expect(knowledge.packages).toEqual(['one', 'two']);
    expect(knowledge.resolve('card')).toMatchObject({
      kind: 'found',
      component: { package: 'one' },
    });
    expect(knowledge.resolve('panel')).toMatchObject({
      kind: 'found',
      component: { package: 'two', importSpecifier: 'two' },
    });
  });

  test('resolves an id, and a name or export name only when one component has it', () => {
    const knowledge = componentKnowledge();
    const button = knowledge.components.find((candidate) => candidate.id === 'button')!;
    expect(knowledge.resolve('button')).toEqual({ kind: 'found', component: button });
    expect(knowledge.resolve('Button')).toEqual({ kind: 'found', component: button });
    expect(knowledge.resolve(' BUTTON ')).toEqual({ kind: 'found', component: button });
    expect(knowledge.resolve('no-such-component')).toEqual({ kind: 'unknown' });
  });

  test('reports a name that two components share as ambiguous, with both as candidates', () => {
    const knowledge = new ComponentKnowledge([
      source('one', component('first-card', { name: 'Card', exportName: 'FirstCard' })),
      source('two', component('second-card', { name: 'Card', exportName: 'SecondCard' })),
    ]);
    const resolution = knowledge.resolve('card');
    expect(resolution.kind).toBe('ambiguous');
    if (resolution.kind !== 'ambiguous') return;
    expect(resolution.candidates.map((candidate) => candidate.id)).toEqual([
      'first-card',
      'second-card',
    ]);
    // Each one is still reachable by its own id and by its own export name.
    expect(knowledge.resolve('first-card').kind).toBe('found');
    expect(knowledge.resolve('SecondCard').kind).toBe('found');
  });

  test('prefers an id over a name that another component carries', () => {
    const knowledge = new ComponentKnowledge([
      source(
        'one',
        component('card', { name: 'Card' }),
        component('panel', { name: 'Card', exportName: 'Panel' }),
      ),
    ]);
    expect(knowledge.resolve('card')).toMatchObject({
      kind: 'found',
      component: { id: 'card' },
    });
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

  test('UI-125 carries the coarse-pointer floor of the published manifest, with its condition', () => {
    const claims = componentKnowledge().claimsOn('UI-125');
    expect(claims).toEqual([
      expect.objectContaining({
        kind: 'package',
        package: '@lostgradient/cinder',
        claim: expect.objectContaining({
          handling: 'default',
          conditions: ['pointer: coarse'],
        }),
      }),
    ]);
  });
});

describe('the knowledge assets the build writes', () => {
  /** A temporary directory the assets go to, removed when `use` ends. */
  async function inDirectory<Result>(use: (directory: string) => Promise<Result>): Promise<Result> {
    const directory = await mkdtemp(join(tmpdir(), 'cinder-knowledge-assets-'));
    try {
      return await use(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const unpublished = async () => null;

  test('give every component of every package a detail the tools can read', async () => {
    await inDirectory(async (directory) => {
      const written = new Set(
        await writeKnowledgeAssets(directory, { publishedVersion: unpublished }),
      );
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
      // The components' details, the package list, the guidance index with one file per topic it
      // names, and the tokens.
      const index = guidanceIndexSchema.parse(
        JSON.parse(await readFile(join(directory, GUIDANCE_INDEX_PATH), 'utf8')),
      );
      expect(written.has(TOKENS_PATH)).toBe(true);
      for (const { topic } of index.topics)
        expect(written.has(guidanceTopicPath(topic))).toBe(true);
      expect(written.size).toBe(knowledge.components.length + 1 + 1 + index.topics.length + 1);
    });
  });

  test('read every artifact through the package export, and publish no more of an example than its own fields', async () => {
    await inDirectory(async (directory) => {
      await writeKnowledgeAssets(directory, { publishedVersion: unpublished });
      const read = async (packageName: string, id: string) =>
        knowledgeAssetSchema.parse(
          JSON.parse(await readFile(join(directory, knowledgeAssetPath(packageName, id)), 'utf8')),
        );
      const button = await read('@lostgradient/cinder', 'button');
      expect(button.constraints?.rules.length).toBeGreaterThan(0);
      expect(button.constraints).not.toHaveProperty('component');
      expect(button.examples?.length).toBeGreaterThan(0);
      // The authored examples carry `featured`, which is not part of what the tools publish.
      const assets = await Promise.all(
        componentKnowledge().components.map((candidate) => read(candidate.package, candidate.id)),
      );
      const everyExample = assets.flatMap((asset) => asset.examples ?? []);
      expect(everyExample.length).toBeGreaterThan(0);
      for (const example of everyExample) {
        expect(Object.keys(example).toSorted()).toEqual(['code', 'description', 'id', 'title']);
      }
      const terminal = await read('@lostgradient/terminal', 'terminal');
      expect(terminal.constraints).toBeUndefined();
    });
  });

  test('say which components read a token, through the shared stylesheets they import too, and what it resolves to', async () => {
    await inDirectory(async (directory) => {
      await writeKnowledgeAssets(directory, { publishedVersion: unpublished });
      const { tokens } = tokensDocumentSchema.parse(
        JSON.parse(await readFile(join(directory, TOKENS_PATH), 'utf8')),
      );
      const token = (name: string) => tokens.find((candidate) => candidate.name === name)!;
      // Every field component: the ones that paint a disabled fill, and the ones that take it from
      // the shared `_input-frame.css` (MarkdownField's own stylesheet never names the token).
      expect(token('--cinder-control-background-disabled').readBy).toEqual(
        expect.arrayContaining([
          'input',
          'textarea',
          'select',
          'multi-select',
          'combobox',
          'tag-input',
          'pin-input',
          'date-range-field',
          'markdown-field',
        ]),
      );
      expect(token('--cinder-control-background-disabled').readBy).toEqual(
        token('--cinder-control-background-disabled').readBy.toSorted(),
      );
      // The smallest text is 12px, not the 11px reviewers misread it as: rem at a 16px root.
      expect(token('--cinder-text-xs')).toMatchObject({
        light: '0.75rem',
        resolved: { light: '12px', dark: '12px' },
      });
      // A chain of var() reaches a value, and the value as written stays beside it.
      const disabled = token('--cinder-control-background-disabled');
      expect(disabled.light).toStartWith('var(');
      expect(disabled.resolved.light).not.toContain('var(');
      // A component of another package is listed too.
      expect(token('--cinder-text-default').readBy).toEqual(
        expect.arrayContaining(['button', 'chat', 'terminal']),
      );
      // Each component's own list is its asset's `tokensRead`.
      const read = async (packageName: string, id: string) =>
        knowledgeAssetSchema.parse(
          JSON.parse(await readFile(join(directory, knowledgeAssetPath(packageName, id)), 'utf8')),
        );
      const textarea = await read('@lostgradient/cinder', 'textarea');
      expect(textarea.tokensRead).toContain('--cinder-control-background-disabled');
      const markdownField = await read('@lostgradient/cinder', 'markdown-field');
      expect(markdownField.tokensRead).toContain('--cinder-control-background-disabled');
      for (const name of textarea.tokensRead) {
        expect(token(name).readBy).toContain('textarea');
      }
    });
  });

  test('record each package’s published version, and null for one that has none', async () => {
    await inDirectory(async (directory) => {
      const versions: Record<string, string | null> = {
        '@lostgradient/cinder': '11.0.0',
        '@lostgradient/chat': '12.0.0',
        '@lostgradient/editor': '13.0.0',
        '@lostgradient/terminal': null,
      };
      await writeKnowledgeAssets(directory, {
        publishedVersion: async (name) => versions[name] ?? null,
      });
      const { packages } = knowledgePackagesSchema.parse(
        JSON.parse(await readFile(join(directory, KNOWLEDGE_PACKAGES_PATH), 'utf8')),
      );
      expect(packages).toEqual(
        COMPONENT_SOURCES.map(({ name }) => ({ name, publishedVersion: versions[name] ?? null })),
      );
    });
  });

  test('fail the build when two packages share a component id, before they write anything', async () => {
    await inDirectory(async (directory) => {
      const failure = await rejectionOf(
        writeKnowledgeAssets(directory, {
          publishedVersion: unpublished,
          sources: [source('one', component('card')), source('two', component('card'))],
        }),
      );
      expect((failure as Error).message).toContain('two packages');
      expect(await readdir(directory)).toEqual([]);
    });
  });

  test('fail the build when a manifest promises an artifact its package does not export', async () => {
    await inDirectory(async (directory) => {
      const failure = await rejectionOf(
        writeKnowledgeAssets(directory, {
          publishedVersion: unpublished,
          sources: [
            source(
              '@lostgradient/chat',
              component('chat', { import: '@lostgradient/chat', hasConstraints: true }),
            ),
          ],
        }),
      );
      expect((failure as Error).message).toContain('@lostgradient/chat/chat/constraints');
    });
  });
});
