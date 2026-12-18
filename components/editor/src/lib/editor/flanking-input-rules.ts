/**
 * Mark input rules that open and close where CommonMark would.
 *
 * Milkdown's star emphasis, strong and strikethrough rules fire on any pair of delimiters, so typing
 * `2 * 3 * 4` italicised ` 3 ` and moved the spaces out of it. CommonMark opens a run only on a
 * delimiter followed by a character other than whitespace, and closes it only on one preceded by
 * such a character; these rules ask the same of what was typed. Each keeps its preset's attributes.
 */

import type { MilkdownPlugin } from '@milkdown/ctx';

type MarkInputRuleRuntime = {
  $inputRule: typeof import('@milkdown/kit/utils').$inputRule;
  markRule: typeof import('@milkdown/kit/prose').markRule;
  emphasisSchema: typeof import('@milkdown/kit/preset/commonmark').emphasisSchema;
  strongSchema: typeof import('@milkdown/kit/preset/commonmark').strongSchema;
  strikethroughSchema: typeof import('@milkdown/kit/preset/gfm').strikethroughSchema;
};

/** `*text*`, with text that neither starts nor ends with whitespace. */
const EMPHASIS_STAR_INPUT_PATTERN = /(?:^|[^*])\*(?=[^\s*])([^*]*?[^\s*])\*$/;
/**
 * `**text**` or `__text__`, with text that neither starts nor ends with whitespace. CommonMark lets
 * asterisks open and close inside a word (`foo**bar**`); underscores need a word boundary.
 */
const STRONG_INPUT_PATTERN =
  /(?:\*\*|(?<![\w:/])__)(?=[^\s*_])([^*_]*?[^\s*_])(?:\*\*|__(?![\w/]))$/;
/** `~text~` or `~~text~~`, with text that neither starts nor ends with whitespace. */
const STRIKETHROUGH_INPUT_PATTERN = /(?<![\w:/])(~{1,2})(?=\S)(.*?\S)\1(?!\w|\/)$/;

/** The three rules, built on the presets' own mark types once their runtime has loaded. */
export function createFlankingMarkInputRules(runtime: MarkInputRuleRuntime): MilkdownPlugin[] {
  const { $inputRule, markRule, emphasisSchema, strongSchema, strikethroughSchema } = runtime;
  return [
    $inputRule((ctx) =>
      markRule(EMPHASIS_STAR_INPUT_PATTERN, emphasisSchema.type(ctx), {
        getAttr: () => ({ marker: '*' }),
        // The pattern may take the character before the opening star; the mark starts after it.
        updateCaptured: ({ fullMatch, start }) =>
          fullMatch.startsWith('*') ? {} : { fullMatch: fullMatch.slice(1), start: start + 1 },
      }),
    ),
    $inputRule((ctx) =>
      markRule(STRONG_INPUT_PATTERN, strongSchema.type(ctx), {
        getAttr: (match) => ({ marker: match[0].startsWith('*') ? '*' : '_' }),
      }),
    ),
    $inputRule((ctx) => markRule(STRIKETHROUGH_INPUT_PATTERN, strikethroughSchema.type(ctx))),
  ];
}
