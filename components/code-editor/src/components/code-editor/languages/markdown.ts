/**
 * Markdown built straight on the Lezer parser. `@codemirror/lang-markdown` imports the HTML, CSS
 * and JavaScript languages for embedded markup, which would download three more languages with
 * this one.
 */
import { defineLanguageFacet, Language, languageDataProp } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { GFM, parser } from '@lezer/markdown';

const data = defineLanguageFacet({ commentTokens: { block: { open: '<!--', close: '-->' } } });

const markdown = new Language(
  data,
  parser.configure([GFM, { props: [languageDataProp.add({ Document: data })] }]),
  [],
  'markdown',
);

export const language = (): Extension => markdown;
