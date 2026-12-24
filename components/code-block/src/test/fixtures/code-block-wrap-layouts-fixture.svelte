<!--
  @component Many wrapping CodeBlocks in one render: lines of punctuation and quotes, highlighted
  under twelve themes so their tokens fall in many layouts, through a highlighter and through
  `highlightedHtml`. Server rendering spawns a process, so one render holds them all.
-->
<script lang="ts" module>
  import typescript from '@shikijs/langs/typescript';
  import catppuccinMocha from '@shikijs/themes/catppuccin-mocha';
  import dracula from '@shikijs/themes/dracula';
  import githubDark from '@shikijs/themes/github-dark';
  import githubLight from '@shikijs/themes/github-light';
  import materialTheme from '@shikijs/themes/material-theme';
  import minLight from '@shikijs/themes/min-light';
  import monokai from '@shikijs/themes/monokai';
  import nightOwl from '@shikijs/themes/night-owl';
  import nord from '@shikijs/themes/nord';
  import oneDarkPro from '@shikijs/themes/one-dark-pro';
  import tokyoNight from '@shikijs/themes/tokyo-night';
  import vitesseDark from '@shikijs/themes/vitesse-dark';
  import { createHighlighterCoreSync } from 'shiki/core';
  import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

  const themes = [
    catppuccinMocha,
    dracula,
    githubDark,
    githubLight,
    materialTheme,
    minLight,
    monokai,
    nightOwl,
    nord,
    oneDarkPro,
    tokyoNight,
    vitesseDark,
  ];
  const shiki = createHighlighterCoreSync({
    themes,
    langs: [typescript],
    engine: createJavaScriptRegexEngine(),
  });

  export const lines = [
    `const wrap = { open: '{ ', close: ' }' };`,
    `const braces = { open: '{', close: ' }' };`,
    `return { prefix: '[ ', suffix: ' ]' };`,
    `return { suffix: ' ]' };`,
    `const text = '{ ' + body + ' }';`,
    `console.log({ end: ' }' });`,
    `const format = (body: string) => ({ start: '(', end: ' )' });`,
    `parts.push(' }' );`,
    `const [a, b] = ['{ ', ' }'];`,
    'const css = `a { ${body} }`;',
    'const css = { rule: ` }` };',
    `const list = { separator: ' , ' };`,
    `const o = { separator: ', ' };`,
    `const o = { joiner: ' . ' };`,
    `f({ last: ' ;' });`,
    `const s = { sep: ' : ' };`,
    `{ ' }' }`,
    `const operators = { arrow: '/=>' };`,
    `lines.join(' },' );`,
    `expect(output).toBe(' }' );`,
    // Split so that the unused-code check does not read this sample as an import.
    `${'import'} { a } from ' ./x' ;`,
    `const x = { a: "/" };`,
    `const x = { a: ' ' };`,
  ];

  export const layouts = themes.flatMap((theme) =>
    lines.flatMap((code) =>
      (['highlighter', 'highlightedHtml'] as const).map((path) => ({
        path,
        theme: theme.name ?? '',
        code,
      })),
    ),
  );

  // No time limit: a cold grammar on a busy machine would give server and browser different HTML.
  export const highlight = (code: string, theme: string): string =>
    shiki.codeToHtml(code, { lang: 'typescript', theme, tokenizeTimeLimit: 0 });
</script>

<script lang="ts">
  import CodeBlock from '../../components/code-block/code-block.svelte';
</script>

{#each layouts as { path, theme, code }, index (index)}
  <CodeBlock
    {code}
    wrap
    {...path === 'highlighter'
      ? { language: 'typescript', highlighter: (source: string) => highlight(source, theme) }
      : { highlightedHtml: highlight(code, theme) }}
  />
{/each}
