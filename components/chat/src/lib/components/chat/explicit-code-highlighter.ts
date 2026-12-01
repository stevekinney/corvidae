import type { Highlighter } from '@lostgradient/cinder';

/**
 * What Chat falls back to under the `explicit-code-highlighter` build condition: nothing. A bundle
 * built with that condition never reaches Cinder's full-registry highlighter, so every Chat in it
 * must receive its highlighter through the `codeHighlighter` prop, and a Chat without one draws
 * plain code. See `./default-code-highlighter.ts`.
 */
export const defaultCodeHighlighter: Highlighter | undefined = undefined;
