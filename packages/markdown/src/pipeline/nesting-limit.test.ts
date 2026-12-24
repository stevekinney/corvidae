import { describe, expect, it } from 'bun:test';
import type { Root } from 'mdast';
import type {
  Construct,
  Effects,
  Event,
  State,
  Token,
  TokenizeContext,
} from 'micromark-util-types';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { type Plugin, unified } from 'unified';
import { renderMarkdown } from '../rendering/render.js';
import { roundTrip } from './index.js';
import { remarkNestingLimit } from './nesting-limit.js';
import { workToParse } from './nesting-limit.test-support.js';

function gfm() {
  return unified().use(remarkParse).use(remarkGfm);
}

/** The constructs micromark tries, in order, for each content type and character. */
function constructOrder(limited: boolean): Record<string, string[]> {
  const order: Record<string, string[]> = {};
  const spy: Construct = {
    tokenize(_effects, _ok, nok) {
      const { constructs } = this.parser;
      const disabled = new Set(constructs.disable.null ?? []);
      for (const content of [
        'document',
        'contentInitial',
        'flowInitial',
        'flow',
        'string',
        'text',
      ] as const) {
        for (const [code, listed] of Object.entries(constructs[content])) {
          order[`${content} ${code}`] = [listed]
            .flat()
            .flatMap((construct) => (construct ? [construct.name ?? ''] : []))
            .filter((name) => !disabled.has(name))
            .map((name) => name.replace(/^bounded:/, ''));
        }
      }
      return nok;
    },
  };
  const remarkSpy: Plugin<[], Root> = function () {
    (this.data().micromarkExtensions ??= []).push({ text: { 97: spy } });
  };
  if (limited) gfm().use(remarkNestingLimit).use(remarkSpy).parse('a');
  else gfm().use(remarkSpy).parse('a');
  return order;
}

/** The extension the plugin registers. */
function limit() {
  const [extension] = unified().use(remarkNestingLimit).freeze().data().micromarkExtensions ?? [];
  if (extension === undefined) throw new Error('No extension');
  return extension;
}

/** A context that counts how often its events are searched. */
function countedContext(): { context: TokenizeContext; searches: () => number } {
  let searches = 0;
  const context = {
    parser: { gfmFootnotes: [] },
    get events() {
      searches += 1;
      return [] as Event[];
    },
  } as unknown as TokenizeContext;
  return { context, searches: () => searches };
}

function tokenizeAt(construct: unknown, context: TokenizeContext): void {
  const rejected: State = () => undefined;
  const state = (construct as Construct).tokenize.call(context, {} as Effects, rejected, rejected);
  state(93);
}

// GFM reads `_` and `*` next to an address as part of it, before emphasis.
const ADDRESSES: readonly string[] = [
  '__init__@example.com',
  '_support_@example.com',
  '_team@example.com',
  'Mail __init__@example.com today',
  '**_ops@example.com**',
  '(_ops@example.com)',
  '_see ops@example.com_',
  '*ops@example.com*',
  '_www.example.com_',
  '*www.example.com*',
  'www.example.com/__init__',
  '_https://a.example_',
  'https://a.example/_a_',
  '~~www.example.com~~',
  '_xmpp:foo@example.com',
];

describe('the nesting limit inside the limit', () => {
  it('tries the constructs for each character in the same order', () => {
    expect(constructOrder(true)).toEqual(constructOrder(false));
  });

  it('reads email, web and www addresses as before', () => {
    for (const source of ADDRESSES) {
      expect({ source, tree: gfm().use(remarkNestingLimit).parse(source) }).toEqual({
        source,
        tree: gfm().parse(source),
      });
    }
    expect(renderMarkdown('__init__@example.com').html).toContain(
      'href="mailto:__init__@example.com"',
    );
    expect(roundTrip('__init__@example.com').serialized).not.toContain('**');
  });
});

describe('the work the nesting limit does', () => {
  it('searches back for a footnote call once for each image opener', () => {
    const extension = limit();
    const { context, searches } = countedContext();
    const [, footnoteCall] = [extension.text?.[93]].flat();
    const image = [extension.text?.[33]].flat()[0];
    image?.resolve?.([['enter', {} as Token, context]], context);

    tokenizeAt(footnoteCall, context);
    const first = searches();
    tokenizeAt(footnoteCall, context);
    tokenizeAt(footnoteCall, context);

    expect(first).toBeGreaterThan(0);
    expect(searches()).toBe(first);
  });

  // The full set of openers is in `nesting-limit.slow.test.ts`.
  it('grows with the input when the openers are more than the limit', () => {
    const inputs: readonly ((size: number) => string)[] = [
      (size) => '[a'.repeat(size / 2),
      (size) => '[^a'.repeat(size / 3),
      (size) => '![^a\n'.repeat(size / 5),
      (size) => '[a '.repeat(size / 3),
      (size) => `${'['.repeat(size / 4)}${'] a'.repeat(size / 4)}`,
      (size) => `${'['.repeat(size / 5)}m${'](u)'.repeat(size / 5)}`,
    ];
    for (const input of inputs) {
      const source = input(1000).slice(0, 20);
      const small = workToParse(input(1000), true);

      expect({ source, grown: workToParse(input(8000), true) / small < 10 }).toEqual({
        source,
        grown: true,
      });
    }
  });

  it('does not search for an opener when none is waiting', () => {
    const extension = limit();
    const { context, searches } = countedContext();
    const [labelEnd] = [extension.text?.[93]].flat();

    tokenizeAt(labelEnd, context);

    expect(searches()).toBe(0);
  });

  it('leaves a closer that nothing can take with nothing to search for', () => {
    const runs = Array.from({ length: 4 }, (_, index) => ({
      type: 'attentionSequence' as const,
      start: { line: 1, column: 1, offset: index },
      end: { line: 1, column: 1, offset: index + 1 },
      _open: false,
      _close: true,
    }));
    const context = { sliceSerialize: () => '*' } as unknown as TokenizeContext;

    limit().insideSpan?.null?.[0]?.resolveAll?.(
      runs.map((run) => ['enter', run as Token, context]),
      context,
    );

    expect(runs.filter((run) => run._close)).toHaveLength(0);
  });
});
