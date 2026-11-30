import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { EXCLUDED_FILES, findActionRowMetadata } from './check-action-row-metadata';
import { allowlistRaises, collectFiles, judgeCounts } from './owner-rule-guard-support';

describe('action row metadata', () => {
  test('reports the parent line when a block separates a Button and a Badge', () => {
    const source = 'Intro\n<div>\n  <Button />\n  {#if selected}<Badge />{/if}\n</div>';
    expect(findActionRowMetadata(source).map((site) => Number.parseInt(site))).toEqual([2]);
  });

  test('reports each parent once in opening line order', () => {
    const source = [
      '<div>',
      '  <section><Button /><Badge /></section>',
      '  <Button>Add to the query</Button>',
      '  <Badge>Keyword</Badge>',
      '  <Text variant="caption">System</Text>',
      '</div>',
    ].join('\n');
    expect(findActionRowMetadata(source).map((site) => Number.parseInt(site))).toEqual([1, 2]);
  });

  test.each([
    ['an unquoted static caption', '<Text variant=caption />'],
    ['a regular expression beside the children', '<Button />{value && /\\{/.test(value)}<Badge />'],
    ['a double-quoted caption', '<Text variant="caption">System</Text>'],
    ['a single-quoted caption', "<Text\n variant = 'caption' />"],
    ['if branches', '{#if selected}<Button />{:else}<Badge />{/if}'],
    ['each branches', '{#each items as item}<Button label={item} />{:else}<Badge />{/each}'],
    ['a key block', '<Button />{#key selected}<Badge />{/key}'],
    ['a snippet block', '<Button />{#snippet metadata()}<Badge />{/snippet}'],
  ])('reports %s in the action row', (_name, markup) => {
    const source = markup.startsWith('<Text') ? `<Button />${markup}` : markup;
    expect(findActionRowMetadata(`<div>${source}</div>`)).toHaveLength(1);
  });

  test('accepts field metadata and actions in separate parents', () => {
    expect(findActionRowMetadata('<div><p><Badge /></p><div><Button /></div></div>')).toEqual([]);
  });

  test('requires an exact component name and a literal caption variant', () => {
    const source = [
      '<div><Button /><Text /><Text variant="body" /></div>',
      '<div><Button /><Text variant={kind} /><Text variant="caption{suffix}" /></div>',
      `<div><Button /><Text data-variant="caption" title='variant="caption"' /></div>`,
      '<div><Button /><Text {...{ variant: "caption" }} /></div>',
      '<div><Button /><BadgeIcon /><Badge.Icon /><Text.Caption variant="caption" /></div>',
      '<div><Button.Group /><ButtonLink /><Badge /></div>',
      '<Button /><Badge />',
    ].join('\n');
    expect(findActionRowMetadata(source)).toEqual([]);
  });

  test('ignores tag-shaped text in scripts, styles, comments and expressions', () => {
    const source = [
      '<script>const example = "<div><Button /><Badge /></div>";</script>',
      '<style>div::before { content: "<div><Button /><Badge /></div>"; }</style>',
      '<!-- <div><Button /><Badge /></div> -->',
      '<div>',
      '  <Button label={choose({ example: "<Badge />" })} />',
      '  {"<Badge />"}',
      '  <span title="<Badge />"></span>',
      '</div>',
      '<div><Button /><input /><Badge /></div>',
    ].join('\n');
    expect(findActionRowMetadata(source).map((site) => Number.parseInt(site))).toEqual([9]);
  });

  test('scans playground examples while excluding fixture, mock and harness filenames', () => {
    const directory = mkdtempSync(join(tmpdir(), 'action-row-metadata-'));
    const source = '<div><Button /><Badge /></div>';
    try {
      for (const name of [
        'row.test-harness.svelte',
        'row.test-fixture.svelte',
        'row-fixture.svelte',
        'row.fixture.svelte',
        'row-mock.svelte',
        'row.test-fixture.example.svelte',
        'row.example.svelte',
      ]) {
        writeFileSync(join(directory, name), source);
      }
      const paths: string[] = [];
      collectFiles(directory, new Set(['.svelte']), paths, EXCLUDED_FILES);
      expect(paths.map((path) => basename(path)).toSorted()).toEqual([
        'row.example.svelte',
        'row.test-fixture.example.svelte',
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('accepts the existing count and rejects new sites or a raised allowance', () => {
    const file = 'row.svelte';
    const source = '<div><Button /><Badge /></div>';
    const baseline = { [file]: 1 };
    expect(judgeCounts(new Map([[file, findActionRowMetadata(source)]]), baseline)).toEqual({
      problems: [],
      stale: [],
    });
    const grown = new Map([[file, findActionRowMetadata(`${source}\n${source}`)]]);
    expect(judgeCounts(grown, baseline).problems).toEqual([expect.stringContaining(`${file}:2`)]);
    expect(judgeCounts(grown, {}).problems).toHaveLength(2);
    expect(allowlistRaises({ [file]: 2 }, baseline)).toHaveLength(1);
    expect(allowlistRaises({ 'new.svelte': 1 }, baseline)).toHaveLength(1);
    expect(allowlistRaises({}, baseline)).toEqual([]);
  });
});
