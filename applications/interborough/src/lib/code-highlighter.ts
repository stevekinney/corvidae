import { shikiHighlighter } from '@lostgradient/cinder';

const themeOptions = { light: 'github-light', dark: 'github-dark' } as const;

const themeLoaders = {
  'github-light': () => import('@shikijs/themes/github-light'),
  'github-dark': () => import('@shikijs/themes/github-dark'),
};

/** Shared curated highlighter for the console's syntax-highlighted CodeBlocks. */
export const codeHighlighter = shikiHighlighter({
  theme: themeOptions,
  languageLoaders: {
    json: () => import('@shikijs/langs/json'),
    typescript: () => import('@shikijs/langs/typescript'),
  },
  themeLoaders,
});

/**
 * The highlighter every Chat in the console draws its transcript with, passed as `codeHighlighter`.
 *
 * It holds the grammars Markdown highlights with (`BUNDLED_LANGUAGES` in
 * `packages/markdown/src/rendering/highlighter.ts`), JSON for every tool call's arguments and
 * result, and the grammars those embed, in the two GitHub themes the console's other highlighter
 * uses. Cinder resolves a fence's alias (`ts`, `py`, `sh`, `yml`) from each grammar's own metadata.
 * A language outside this list renders as plain text with a console warning. Adding one is a line
 * here and a line in the grammar list `scripts/build.slow.test.ts` holds, which keeps the bundle's
 * size a decision.
 */
export const chatCodeHighlighter = shikiHighlighter({
  theme: themeOptions,
  languageLoaders: {
    bash: () => import('@shikijs/langs/bash'),
    css: () => import('@shikijs/langs/css'),
    diff: () => import('@shikijs/langs/diff'),
    html: () => import('@shikijs/langs/html'),
    javascript: () => import('@shikijs/langs/javascript'),
    json: () => import('@shikijs/langs/json'),
    markdown: () => import('@shikijs/langs/markdown'),
    postcss: () => import('@shikijs/langs/postcss'),
    python: () => import('@shikijs/langs/python'),
    shellscript: () => import('@shikijs/langs/shellscript'),
    sql: () => import('@shikijs/langs/sql'),
    svelte: () => import('@shikijs/langs/svelte'),
    typescript: () => import('@shikijs/langs/typescript'),
    yaml: () => import('@shikijs/langs/yaml'),
  },
  themeLoaders,
});
