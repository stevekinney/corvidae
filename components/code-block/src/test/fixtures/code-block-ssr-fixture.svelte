<!--
  @component CodeBlock over a real, synchronous Shiki highlighter, for server rendering and
  hydration tests. Server props are data only, so the highlighter lives here and `kind` picks it.
-->
<script lang="ts" module>
  import typescript from '@shikijs/langs/typescript';
  import githubDark from '@shikijs/themes/github-dark';
  import githubLight from '@shikijs/themes/github-light';
  import nightOwl from '@shikijs/themes/night-owl';
  import { createHighlighterCoreSync } from 'shiki/core';
  import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

  const shiki = createHighlighterCoreSync({
    themes: [githubLight, githubDark, nightOwl],
    langs: [typescript],
    engine: createJavaScriptRegexEngine(),
  });

  // Shiki stops tokenizing a line after 500ms of wall-clock time and paints the rest as one token,
  // so a cold grammar on a busy machine would give the server and the browser different HTML.
  const options = { lang: 'typescript', tokenizeTimeLimit: 0 } as const;

  // Night Owl with its faint comment color (3.87 to 1 on its own background) made readable.
  export const highlightReadable = (code: string): string =>
    shiki.codeToHtml(code, {
      ...options,
      theme: 'night-owl',
      colorReplacements: { '#637777': '#7c8f8f' },
    });

  export const highlight = (code: string, theme: 'night-owl' | 'dual' = 'night-owl'): string =>
    theme === 'dual'
      ? shiki.codeToHtml(code, {
          ...options,
          themes: { light: 'github-light', dark: 'github-dark' },
          defaultColor: false,
        })
      : shiki.codeToHtml(code, { ...options, theme });
</script>

<script lang="ts">
  import CodeBlock from '../../components/code-block/code-block.svelte';
  import type { CodeBlockProps } from '../../components/code-block/code-block.types.ts';

  let {
    kind,
    theme = 'night-owl',
    onHighlight,
    ...props
  }: CodeBlockProps & {
    kind?: 'sync' | 'async' | 'rejects';
    theme?: 'night-owl' | 'dual';
    onHighlight?: () => void;
  } = $props();

  function sync(code: string): string {
    onHighlight?.();
    return highlight(code, theme);
  }

  async function later(code: string): Promise<string> {
    return sync(code);
  }

  function rejects(): Promise<string> {
    return Promise.reject(new Error('Only the browser has this highlighter.'));
  }

  const highlighters = { sync, async: later, rejects };
</script>

<CodeBlock {...props} {...kind === undefined ? {} : { highlighter: highlighters[kind] }} />
