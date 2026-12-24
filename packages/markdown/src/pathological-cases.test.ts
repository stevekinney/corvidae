/**
 * Correctness checks for pathological Markdown documents.
 *
 * DEP-35: Markdown dialect + deterministic serialization pipeline
 *
 * These assertions were split out of performance.test.ts: the wall-clock
 * budgets that used to sit alongside them are non-deterministic under
 * machine load and now live in
 * `../scripts/benchmarks/performance.bench.ts`, run on demand via
 * `bun run test:benchmarks`. This file keeps the correctness assertion
 * (`result.passes`) that must run in the default suite.
 */

import { describe, expect, it } from 'bun:test';
import type { Nodes } from 'mdast';
import type { Token, TokenizeContext } from 'micromark-util-types';
import { unified } from 'unified';
import { parseOrThrow, roundTrip, serialize } from './pipeline/index.js';
import { remarkNestingLimit } from './pipeline/nesting-limit.js';
import { renderMarkdownAsync } from './rendering/render-async.js';
import { renderMarkdown, renderMarkdownWithMath } from './rendering/render.js';
import { parseMarkdownPlaceholderTokens } from './templates/placeholder-source-scanner.js';

/** The documented limit, which is part of the parser's behavior. */
const MAXIMUM_NESTING_DEPTH = 32;

const CONTAINERS = new Set(['blockquote', 'list', 'footnoteDefinition']);
const MARKS = new Set(['emphasis', 'strong', 'delete']);

/** The most nodes of `types` on one path from the root. */
function deepest(node: Nodes, types: ReadonlySet<string>): number {
  const below = 'children' in node ? node.children.map((child) => deepest(child, types)) : [];
  return Math.max(0, ...below) + (types.has(node.type) ? 1 : 0);
}

/** Every character of text in the tree. */
function textOf(node: Nodes): string {
  if ('children' in node) return node.children.map(textOf).join('');
  if (node.type === 'image') return node.alt ?? '';
  return 'value' in node ? node.value : '';
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

// Each input opens `levels` levels; every level holds one `word`.
const CONTAINER_INPUTS: Record<string, (levels: number) => string> = {
  quotes: (levels) => `${'> '.repeat(levels)}word`,
  'ordered lists': (levels) => `${'1. '.repeat(levels)}word`,
  'bulleted lists': (levels) => `${'- '.repeat(levels)}word`,
  'a mix': (levels) => `${'> - 1. '.repeat(Math.ceil(levels / 3))}word`,
  'indented lists': (levels) =>
    Array.from({ length: levels }, (_, depth) => `${'  '.repeat(depth)}- word`).join('\n'),
  'quotes a line at a time': (levels) =>
    Array.from({ length: levels }, (_, depth) => `${'>'.repeat(depth + 1)} word`).join('\n'),
  'footnote definitions': (levels) => `${'[^a]: '.repeat(levels)}word`,
  'a table in lists': (levels) => {
    const indent = '  '.repeat(levels);
    return `${'- '.repeat(levels)}| word |\n${indent}| - |\n${indent}| word |`;
  },
};

const MARK_INPUTS: Record<string, (levels: number) => string> = {
  emphasis: (levels) => `${'*word '.repeat(levels)}end${' word*'.repeat(levels)}`,
  'underscore emphasis': (levels) => `${'_word '.repeat(levels)}end${' word_'.repeat(levels)}`,
  'one run of asterisks': (levels) => `${'**'.repeat(levels)}word${'**'.repeat(levels)}`,
  strikethrough: (levels) => `${'~~word '.repeat(levels)}end${' word~~'.repeat(levels)}`,
  'alternating marks': (levels) => `${'*a ~~b '.repeat(levels)}word${' b~~ a*'.repeat(levels)}`,
};

describe('nesting limit', () => {
  const levels = MAXIMUM_NESTING_DEPTH * 8;

  for (const [name, input] of Object.entries(CONTAINER_INPUTS)) {
    it(`bounds ${name} and keeps every word`, () => {
      const source = input(levels);
      const ast = parseOrThrow(source);

      expect(deepest(ast, CONTAINERS)).toBeLessThanOrEqual(MAXIMUM_NESTING_DEPTH);
      expect(count(textOf(ast), 'word')).toBe(count(source, 'word'));
    });
  }

  for (const [name, input] of Object.entries(MARK_INPUTS)) {
    it(`bounds ${name} and keeps every word`, () => {
      const source = input(levels);
      const ast = parseOrThrow(source);

      // Two kinds of mark, each with its own stack.
      expect(deepest(ast, MARKS)).toBeLessThanOrEqual(MAXIMUM_NESTING_DEPTH * 2);
      expect(count(textOf(ast), 'word')).toBe(count(source, 'word'));
    });
  }

  // Each run left flagged to close costs the resolver one search back through
  // the text, so this count is the work nested emphasis costs.
  it('leaves a bounded number of closers to search for an opener', () => {
    for (const depth of [levels, levels * 4]) {
      const runs = Array.from({ length: depth * 2 }, (_, index) => ({
        type: 'attentionSequence' as const,
        start: { line: 1, column: 1, offset: index },
        end: { line: 1, column: 1, offset: index + 1 },
        _open: index < depth,
        _close: index >= depth,
      }));
      const context = { sliceSerialize: () => '*' } as unknown as TokenizeContext;
      // The extension's first label resolver is the emphasis limit.
      const [extension] =
        unified().use(remarkNestingLimit).freeze().data().micromarkExtensions ?? [];
      extension?.insideSpan?.null?.[0]?.resolveAll?.(
        runs.map((run) => ['enter', run as Token, context]),
        context,
      );

      expect(runs.filter((run) => run._open).length).toBe(MAXIMUM_NESTING_DEPTH);
      expect(runs.filter((run) => run._close).length).toBe(MAXIMUM_NESTING_DEPTH);
    }
  });

  it('leaves image openers past the limit as text', () => {
    const ast = parseOrThrow(`${'!['.repeat(levels)}word${'](u)'.repeat(levels)}`);

    expect(textOf(ast)).toStartWith('!['.repeat(levels - MAXIMUM_NESTING_DEPTH));
    expect(textOf(ast)).toContain('word');
  });

  it('bounds marks inside the label of a link', () => {
    const ast = parseOrThrow(`[${MARK_INPUTS['emphasis']!(levels)}](u)`);

    expect(deepest(ast, MARKS)).toBeLessThanOrEqual(MAXIMUM_NESTING_DEPTH);
  });

  it('still nests everything up to the limit', () => {
    for (const input of Object.values(CONTAINER_INPUTS)) {
      expect(deepest(parseOrThrow(input(6)), CONTAINERS)).toBeGreaterThanOrEqual(6);
    }
    const quotes = parseOrThrow(CONTAINER_INPUTS['quotes']!(MAXIMUM_NESTING_DEPTH));
    expect(deepest(quotes, CONTAINERS)).toBe(MAXIMUM_NESTING_DEPTH);
    const emphasis = parseOrThrow(MARK_INPUTS['emphasis']!(MAXIMUM_NESTING_DEPTH));
    expect(deepest(emphasis, MARKS)).toBe(MAXIMUM_NESTING_DEPTH);
  });

  it('counts depth by line, so a change of list at the limit still nests', () => {
    const quotes = '> '.repeat(MAXIMUM_NESTING_DEPTH - 1);
    const ast = parseOrThrow(`${quotes}- one\n${quotes}1. two`);
    let node: Nodes = ast;
    while (node.type === 'root' || node.type === 'blockquote') {
      if (node.children[0]?.type !== 'blockquote') break;
      node = node.children[0];
    }

    expect('children' in node && node.children.map((child) => child.type)).toEqual([
      'list',
      'list',
    ]);
  });

  it('serializes input past the limit once, without losing or growing it', () => {
    const inputs = [
      ...Object.values(CONTAINER_INPUTS),
      ...Object.values(MARK_INPUTS),
      (levels: number) => `${'['.repeat(levels)}word${']'.repeat(levels)}`,
      (levels: number) => `${'['.repeat(levels)}word${'](u)'.repeat(levels)}`,
      (levels: number) => `${'!['.repeat(levels)}word${'](u)'.repeat(levels)}`,
    ];
    for (const input of inputs) {
      const source = input(MAXIMUM_NESTING_DEPTH + 8);
      const once = serialize(parseOrThrow(source));
      const twice = serialize(parseOrThrow(once));

      expect(twice).toBe(once);
      expect(count(once, 'word')).toBe(count(source, 'word'));
    }
  });

  it('bounds every renderer and the placeholder scanner', async () => {
    const source = `${'> '.repeat(levels)}word {{name}}`;
    const results = [
      renderMarkdown(source),
      await renderMarkdownWithMath(`${source} $x$`),
      await renderMarkdownAsync(source),
    ];

    for (const { html } of results) {
      expect(count(html, '<blockquote>')).toBe(MAXIMUM_NESTING_DEPTH);
      expect(html).toContain('word');
    }
    expect(parseMarkdownPlaceholderTokens(source).map((token) => token.path)).toEqual(['name']);
  });

  it('bounds text that arrives a piece at a time', () => {
    const source = `${'> '.repeat(levels)}word`;
    for (let end = 1; end <= source.length; end += 16) {
      const { html } = renderMarkdown(source.slice(0, end));
      expect(count(html, '<blockquote>')).toBeLessThanOrEqual(MAXIMUM_NESTING_DEPTH);
    }
  });
});

describe('performance: pathological cases (correctness)', () => {
  it('round-trips a document with 1000 list items', () => {
    const items = Array.from({ length: 1000 }, (_, i) => `- Item ${i + 1}`).join('\n');
    const doc = `# Large List\n\n${items}`;

    const result = roundTrip(doc);

    expect(result.passes).toBe(true);
  });

  it('round-trips a document with 100 tables', () => {
    const tables = Array.from(
      { length: 100 },
      (_, i) => `### Table ${i + 1}\n\n| A | B |\n|---|---|\n| ${i} | ${i + 1} |`,
    ).join('\n\n');
    const doc = `# Many Tables\n\n${tables}`;

    const result = roundTrip(doc);

    expect(result.passes).toBe(true);
  });

  it('round-trips deeply nested blockquotes', () => {
    // Create 20 levels of nesting
    const quotes = Array.from(
      { length: 20 },
      (_, i) => '>'.repeat(i + 1) + ' Level ' + (i + 1),
    ).join('\n');
    const doc = `# Nested Quotes\n\n${quotes}`;

    const result = roundTrip(doc);

    expect(result.passes).toBe(true);
  });

  it('round-trips a very long single paragraph', () => {
    const longPara = 'Word '.repeat(5000);
    const doc = `# Long Paragraph\n\n${longPara}`;

    const result = roundTrip(doc);

    expect(result.passes).toBe(true);
  });
});
