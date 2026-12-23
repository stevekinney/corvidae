import { throwingRejectionOf } from '@lostgradient/testing';
import { afterAll, describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverComponentDefinitions } from './discover.ts';
import {
  exampleMetadataOnlyEdit,
  loadExampleMetadataUncached,
  prepareLiveExamples,
  type LiveExamples,
} from './live-examples.ts';
import { classifyComponentChanges } from './prepared-component-facts.ts';
import {
  useSyntheticSources,
  withSourceFiles,
} from './synthetic-component-sources.test-support.ts';

const { synthetic, restore } = await useSyntheticSources();
afterAll(() => restore());

describe('live example refresh', () => {
  it('recognizes metadata edits only when the executable source cannot read the changed binding', () => {
    const source = `<script module>export const title = 'Old'; export const description = 'Description';</script><p>Hello</p>`;
    expect(exampleMetadataOnlyEdit(source, source.replace('Old', 'New'))).toBe(true);
    expect(exampleMetadataOnlyEdit(source, source.replace('Hello', 'Changed'))).toBe(false);
    const readsTitle = source.replace('<p>Hello</p>', '<p>{title}</p>');
    expect(exampleMetadataOnlyEdit(readsTitle, readsTitle.replace('Old', 'New'))).toBe(false);
    expect(exampleMetadataOnlyEdit(source, source.replace("'Old'", 'dynamicTitle'))).toBe(false);
    const withFunction = source.replace(
      '<p>Hello</p>',
      '<script>function submit() { return 1; }</script><p>Hello</p>',
    );
    expect(exampleMetadataOnlyEdit(withFunction, withFunction.replace('Old', 'New'))).toBe(true);
  });
  it('discards stale snippets and rebuilds public examples after an unnamed edit', async () => {
    const components = await discoverComponentDefinitions();
    const definitions = components.filter(({ name }) => name === 'alpha');
    const cache: LiveExamples = {
      documents: new Map([['alpha', { $schema: 'existing', examples: [{ id: 'gone' }] }]]),
      sources: new Map([
        ['alpha/gone', 'deleted'],
        ['alpha/basic', 'old'],
      ]),
      metadata: new Map(),
    };
    const next = await prepareLiveExamples(
      cache,
      definitions,
      classifyComponentChanges(new Set(), true, new Map(), []),
      true,
    );
    expect(next.documents.get('alpha')).toMatchObject({
      $schema: 'existing',
      examples: [{ id: 'basic', title: 'Alpha basic' }, { id: 'second' }],
    });
    expect(next.sources.has('alpha/gone')).toBe(false);
    expect(next.sources.get('alpha/basic')).toContain('Alpha basic');
  });

  it('refreshes a warmed page when a nested implementation drops a stylesheet dependency', async () => {
    const definitions = await discoverComponentDefinitions();
    const page = await loadExampleMetadataUncached('alpha');
    const familyStyle = '/components/family-thing/family-thing.css';
    expect(page.componentStylesheetUrls).toContain(familyStyle);
    const cache: LiveExamples = {
      documents: new Map(),
      sources: new Map(),
      metadata: new Map([['alpha', page]]),
    };
    const path = join(synthetic.cinder.componentsRoot, 'beta/beta.svelte');
    const change = classifyComponentChanges(
      new Set([path]),
      false,
      new Map([[path, new Set(['beta'])]]),
      [],
    );
    await withSourceFiles(
      synthetic.cinder,
      { 'beta/beta.svelte': '<p>Standalone</p>' },
      async () => {
        const next = await prepareLiveExamples(cache, definitions, change, true);
        const refreshed =
          next.metadata.get('alpha') ?? (await loadExampleMetadataUncached('alpha'));
        expect(refreshed.componentStylesheetUrls).not.toContain(familyStyle);
        expect(cache.metadata.get('alpha')).toBe(page);
      },
    );
  });

  it('applies metadata ordering alone and alongside a scenario edit, rejecting invalid orders atomically', async () => {
    const definitions = await discoverComponentDefinitions();
    const source = synthetic.cinder;
    const path = join(source.componentsRoot, 'alpha/alpha.meta.json');
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    const order = (ids: string[]) => JSON.stringify({ ...meta, exampleOrder: ids });
    const cache: LiveExamples = {
      documents: new Map([
        ['alpha', { $schema: 'existing', examples: [{ id: 'basic' }, { id: 'second' }] }],
      ]),
      sources: new Map(),
      metadata: new Map(),
    };
    const scenario = join(source.componentsRoot, 'alpha/examples/basic.example.svelte');
    const refresh = (...paths: string[]) =>
      prepareLiveExamples(
        cache,
        definitions,
        classifyComponentChanges(new Set(paths), false, new Map(), [source.componentsRoot]),
        true,
      );
    await withSourceFiles(
      source,
      {
        'alpha/alpha.meta.json': order(['second', 'basic']),
        'alpha/examples/basic.example.svelte': readFileSync(scenario, 'utf8').replace(
          'Alpha basic',
          'Updated',
        ),
      },
      async () => {
        for (const paths of [[path], [scenario, path]]) {
          const next = await refresh(...paths);
          expect(next.documents.get('alpha')).toMatchObject({
            $schema: 'existing',
            examples: [{ id: 'second' }, { id: 'basic', title: 'Updated' }],
          });
        }
        writeFileSync(path, order(['second']));
        expect(await throwingRejectionOf(refresh(path))).toThrow('exampleOrder');
        expect(cache.documents.get('alpha')).toMatchObject({
          examples: [{ id: 'basic' }, { id: 'second' }],
        });
      },
    );
  });
});
