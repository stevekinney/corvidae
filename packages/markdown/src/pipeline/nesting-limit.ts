/**
 * A limit on how deeply Markdown can nest (COR-3575).
 *
 * The CommonMark parser's cost grows with the square of the nesting depth or
 * worse: ten thousand characters of `1. 1. 1. …` or `*a *a … a* a*` held a
 * thread for seconds. The cost is in the parser itself, so the limit has to be
 * applied while it tokenizes. Past {@link MAXIMUM_NESTING_DEPTH} a marker is
 * ordinary text: no words are lost, and a document inside the limit parses
 * exactly as it did without this extension.
 *
 * Every processor in this package that parses Markdown uses
 * {@link remarkNestingLimit}, after its other syntax plugins.
 *
 * @module
 */

// The underscored token fields are micromark's own extension interface.
/* oxlint-disable no-underscore-dangle */

import type { Root } from 'mdast';
import {
  attention,
  blockQuote,
  labelEnd,
  labelStartImage,
  labelStartLink,
  list,
} from 'micromark-core-commonmark';
import { gfmAutolinkLiteral } from 'micromark-extension-gfm-autolink-literal';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import type {
  Construct,
  Effects,
  Event,
  Extension,
  State,
  Token,
  TokenizeContext,
} from 'micromark-util-types';
import type { Plugin } from 'unified';

/**
 * The most that can be open at once: block quotes, lists and footnote
 * definitions around a line; `*` and `_` characters waiting for a closer;
 * `~` runs waiting for a closer; and `[` or `![` waiting for a `]`. The last is
 * applied at the `]`, to a `[` or `![` with that many waiting before it.
 *
 * The deepest of 2,113 real Markdown documents nests six containers and two
 * inline marks, so the limit is several times what writing needs.
 */
const MAXIMUM_NESTING_DEPTH = 32;

/**
 * The containers on the line a tokenizer is reading: how many open ones it has
 * matched, and where each new one ended.
 */
type LineContainers = { line: number; continued: number; openedAt: Set<number> };

const lineContainers = new WeakMap<TokenizeContext, LineContainers>();

function containersOnLine(context: TokenizeContext): LineContainers {
  const line = context.now().line;
  let containers = lineContainers.get(context);
  if (containers === undefined || containers.line !== line) {
    containers = { line, continued: 0, openedAt: new Set() };
    lineContainers.set(context, containers);
  }
  return containers;
}

/**
 * How many containers hold the point being read.
 *
 * The tokenizer opens a new container once to see whether there is one, rewinds
 * and opens it again, so new ones are recorded by position: one that ends past
 * the current point is the look ahead.
 */
function depthHere(context: TokenizeContext): number {
  const { continued, openedAt } = containersOnLine(context);
  const offset = context.now().offset;
  return continued + [...openedAt].filter((end) => end <= offset).length;
}

/**
 * A block quote, list or footnote definition that opens only inside the limit.
 *
 * The document tokenizer matches the open containers on each line before it
 * looks for new ones, so counting both gives the depth of the line.
 */
function boundedContainer(construct: Construct): Construct {
  const continuation = construct.continuation;
  if (continuation === undefined) throw new Error(`${construct.name} is not a container`);
  // Core's continuations attempt their own construct by name, which the
  // extension disables so that only the bounded one opens a container.
  const unnamed: Construct = { ...construct };
  delete unnamed.name;

  return {
    ...construct,
    name: `bounded:${construct.name}`,
    tokenize(effects, ok, nok) {
      if (depthHere(this) >= MAXIMUM_NESTING_DEPTH) return nok;
      return construct.tokenize.call(this, effects, ok, nok);
    },
    continuation: {
      tokenize(effects, ok, nok) {
        const attempt: Effects['attempt'] = (constructs, returnState, bogusState) =>
          effects.attempt(
            'name' in constructs && constructs.name === construct.name ? unnamed : constructs,
            returnState,
            bogusState,
          );
        const counted: State = (code) => {
          containersOnLine(this).continued += 1;
          return ok(code);
        };
        return continuation.tokenize.call(this, { ...effects, attempt }, counted, nok);
      },
    },
    // Runs when the container opens, in the look ahead as well.
    resolve(events, context) {
      containersOnLine(context).openedAt.add(context.now().offset);
      return events;
    },
  };
}

/**
 * Every `[` and `![` of each text still waiting for its `]`, in order, and
 * those of them that can still make a link or image. Only the latest can meet a
 * `]`, and one that has is dropped before the next is added, so no other entry
 * is ever a closed one.
 */
const unmatchedLabels = new WeakMap<TokenizeContext, Token[]>();
const usableLabels = new WeakMap<TokenizeContext, Token[]>();

/** The latest opener in `labels` still waiting for its `]`. */
function latestLabel(
  labels: WeakMap<TokenizeContext, Token[]>,
  context: TokenizeContext,
): Token | undefined {
  const waiting = labels.get(context);
  while (waiting?.at(-1)?._balanced) waiting.pop();
  return waiting?.at(-1);
}

/** The texts whose latest opener is a `![` not yet tried as a footnote call. */
const footnoteImages = new WeakSet<TokenizeContext>();

/**
 * GFM's footnote call after a `!`. It searches back through the text to the
 * latest `![` for every `]`, which is quadratic over a long run of them.
 *
 * Only the first `]` after a `![` can make it a call: a footnote label holds no
 * unescaped `]`. So each opener is tried once, and no search crosses another.
 */
function boundedFootnoteCall(construct: Construct): Construct {
  return {
    ...construct,
    name: `bounded:${construct.name}`,
    tokenize(effects, ok, nok) {
      if (!footnoteImages.delete(this)) return nok;
      return construct.tokenize.call(this, effects, ok, nok);
    },
  };
}

/**
 * A link or image opener that is counted as it is read.
 *
 * Every opener stays the token the parser expects, however many there are:
 * GFM's autolink search walks back to the nearest one at each word, so leaving
 * one out sends every word on a walk over the whole run. The limit is applied
 * to the `]` instead.
 */
function countedLabelStart(construct: Construct): Construct {
  return {
    ...construct,
    name: `bounded:${construct.name}`,
    resolve(events, context) {
      const opener = events[0]?.[1];
      if (opener !== undefined) {
        for (const labels of [usableLabels, unmatchedLabels]) {
          // Drop those that have met their `]` before this one covers them, so
          // that closed openers side by side are never counted.
          latestLabel(labels, context);
          const waiting = labels.get(context);
          if (waiting === undefined) labels.set(context, [opener]);
          else waiting.push(opener);
        }
        if (construct === labelStartImage) footnoteImages.add(context);
        else footnoteImages.delete(context);
      }
      return events;
    },
  };
}

/**
 * GFM's email, web and `www.` addresses, which are not read while a `[` or
 * `![` is waiting. GFM finds that out by searching back through the text at
 * each word, past every `]` since the opener, so it is asked only when nothing
 * is waiting. That search stops where an earlier one left off.
 */
function addressConstructs(): NonNullable<Extension['text']> {
  const bounded = new Map<Construct, Construct>();
  const bound = (construct: Construct): Construct => {
    let found = bounded.get(construct);
    if (found === undefined) {
      found = {
        ...construct,
        name: `bounded:${construct.name}`,
        tokenize(effects, ok, nok) {
          if (latestLabel(unmatchedLabels, this) !== undefined) return nok;
          return construct.tokenize.call(this, effects, ok, nok);
        },
      };
      bounded.set(construct, found);
    }
    return found;
  };
  return Object.fromEntries(
    Object.entries(gfmAutolinkLiteral().text ?? {}).map(([code, listed]) => [
      code,
      [listed].flat().flatMap((construct) => (construct ? [bound(construct)] : [])),
    ]),
  );
}

const boundedLabelEnd: Construct = {
  ...labelEnd,
  name: 'bounded:labelEnd',
  tokenize(effects, ok, nok) {
    // Core searches back through the text for the opener at every `]`, so the
    // cases that are plain text whatever follows are answered here, without the
    // search: nothing to close, an opener a link has made inactive, and one
    // with too many openers around it.
    const opener = latestLabel(unmatchedLabels, this);
    if (opener === undefined) return nok;
    // Drops those that have met their `]`, so what is left can be counted.
    latestLabel(usableLabels, this);
    const around = usableLabels.get(this)?.length ?? 0;
    if (!opener._inactive && around <= MAXIMUM_NESTING_DEPTH) {
      return labelEnd.tokenize.call(this, effects, ok, nok);
    }
    return (code) => {
      opener._balanced = true;
      return nok(code);
    };
  },
  resolveTo(events, context) {
    // A link or image formed, so its opener, the latest usable one, is spent.
    latestLabel(usableLabels, context);
    usableLabels.get(context)?.pop();
    latestLabel(unmatchedLabels, context);
    unmatchedLabels.get(context)?.pop();
    const resolved = labelEnd.resolveTo?.(events, context) ?? events;
    // Drop the openers the link has made inactive. No more than the limit were
    // waiting, or it could not have formed.
    const usable = usableLabels.get(context);
    if (usable !== undefined) {
      usableLabels.set(
        context,
        usable.filter((label) => !label._inactive),
      );
    }
    return resolved;
  },
};

type Delimiter = { marker: number; size: number; closes: boolean };

type DelimiterRule = {
  /** The token type of an unresolved run of this mark. */
  readonly type: 'attentionSequence' | 'strikethroughSequenceTemporary';
  /** Whether a closer takes this opener, as the resolver that follows decides it. */
  matches(opener: Delimiter, closer: Delimiter): boolean;
  /** How many characters of each side one match spends. */
  used(opener: Delimiter, closer: Delimiter): number;
  /** How much of the limit a waiting run takes. */
  weight(size: number): number;
};

// CommonMark's rules, including the "multiple of three" one. Each character of
// a run can become its own level, so each one counts.
const attentionRule: DelimiterRule = {
  type: 'attentionSequence',
  matches: (opener, closer) =>
    opener.marker === closer.marker &&
    !((opener.closes || closer.closes) && closer.size % 3 && !((opener.size + closer.size) % 3)),
  used: (opener, closer) => (opener.size > 1 && closer.size > 1 ? 2 : 1),
  weight: (size) => size,
};

// GFM strikethrough: a run closes a run of the same length, whole.
const strikethroughRule: DelimiterRule = {
  type: 'strikethroughSequenceTemporary',
  matches: (opener, closer) => opener.size === closer.size,
  used: (opener) => opener.size,
  weight: () => 1,
};

/**
 * Stop a run from opening once too much is waiting for a closer.
 *
 * This walks the same delimiter stack the resolver does, before the resolver
 * runs. A run it refuses can still close; if nothing uses it, it stays text.
 *
 * It also stops a run that only closes, and that no opener will take, from
 * looking for one: the resolver searches back to the start of the text for
 * each, which is quadratic over a long run of them.
 */
function limitDelimiters(events: Event[], context: TokenizeContext, rule: DelimiterRule): Event[] {
  const openers: Delimiter[] = [];
  let waiting = 0;

  for (const [kind, token] of events) {
    if (kind !== 'enter' || token.type !== rule.type) continue;
    let size = token.end.offset - token.start.offset;
    if (token._open && waiting + rule.weight(size) > MAXIMUM_NESTING_DEPTH) {
      token._open = false;
    }
    const marker = context.sliceSerialize(token).charCodeAt(0);

    if (token._close) {
      let index = openers.length;
      while (size > 0 && index-- > 0) {
        const opener = openers[index];
        const closer: Delimiter = { marker, size, closes: token._open === true };
        if (opener === undefined || !rule.matches(opener, closer)) continue;
        const used = rule.used(opener, closer);
        // Runs between a matched pair can no longer open anything.
        for (const inside of openers.splice(index + 1)) waiting -= rule.weight(inside.size);
        waiting -= rule.weight(opener.size);
        opener.size -= used;
        size -= used;
        if (opener.size === 0) openers.pop();
        else waiting += rule.weight(opener.size);
        index = openers.length;
      }
      // A run that can also open keeps the flag: the "multiple of three" rule
      // reads it when the run is later an opener.
      if (size === token.end.offset - token.start.offset && !token._open) token._close = false;
    }

    if (token._open && size > 0) {
      openers.push({ marker, size, closes: token._close === true });
      waiting += rule.weight(size);
    }
  }

  return events;
}

function boundedDelimiters(construct: Construct, rule: DelimiterRule): Construct {
  const resolveAll = construct.resolveAll;
  if (resolveAll === undefined) throw new Error(`${construct.name} has no resolver`);
  return {
    ...construct,
    name: `bounded:${construct.name}`,
    resolveAll: (events, context) => resolveAll(limitDelimiters(events, context, rule), context),
  };
}

function only(constructs: Construct | Construct[] | undefined): Construct {
  const construct = Array.isArray(constructs) ? constructs[0] : constructs;
  if (construct === undefined) throw new Error('A Markdown construct is missing');
  return construct;
}

function footnoteCallAfterBang(): Construct {
  const constructs = gfmFootnote().text?.[93];
  return only(constructs);
}

function createNestingLimitExtension(): Extension {
  const boundedList = boundedContainer(list);
  // One object for each, listed last as the originals were: GFM reads an email
  // address that starts with `_` before emphasis does.
  const boundedAttention: Construct = {
    ...boundedDelimiters(attention, attentionRule),
    add: 'after',
  };
  const boundedStrikethrough: Construct = {
    ...boundedDelimiters(only(gfmStrikethrough().text?.[126]), strikethroughRule),
    add: 'after',
  };
  const listStarts = [42, 43, 45, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57];

  return {
    disable: {
      null: [
        'blockQuote',
        'list',
        'gfmFootnoteDefinition',
        'labelStartImage',
        'labelStartLink',
        'labelEnd',
        'gfmPotentialFootnoteCall',
        'attention',
        'strikethrough',
        'emailAutolink',
        'protocolAutolink',
        'wwwAutolink',
      ],
    },
    document: {
      ...Object.fromEntries(listStarts.map((code) => [code, boundedList])),
      62: boundedContainer(blockQuote),
      91: boundedContainer(only(gfmFootnote().document?.[91])),
    },
    text: {
      33: countedLabelStart(labelStartImage),
      42: boundedAttention,
      // After the footnote call, which also starts with `[`.
      91: { ...countedLabelStart(labelStartLink), add: 'after' },
      // In core's order: the label end, then the footnote call.
      93: [
        boundedLabelEnd,
        { ...boundedFootnoteCall(footnoteCallAfterBang()), add: 'after' as const },
      ],
      95: boundedAttention,
      126: boundedStrikethrough,
    },
    // A link's label resolves its marks while it is still being read, and runs
    // these before the resolvers already listed.
    insideSpan: {
      null: [
        { resolveAll: (events, context) => limitDelimiters(events, context, attentionRule) },
        { resolveAll: (events, context) => limitDelimiters(events, context, strikethroughRule) },
      ],
    },
  };
}

const nestingLimit = createNestingLimitExtension();
// Apart, because `_` starts both an address and emphasis.
const addresses: Extension = { text: addressConstructs() };

/** The remark plugin that applies the limit; use it after `remark-gfm`. */
export const remarkNestingLimit: Plugin<[], Root> = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(nestingLimit, addresses);
};
