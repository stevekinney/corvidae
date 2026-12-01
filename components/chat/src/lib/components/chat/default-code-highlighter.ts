import { fullShikiHighlighter, type Highlighter } from '@lostgradient/cinder';

/**
 * The highlighter Chat uses when its consumer configures none: Cinder's full-registry highlighter,
 * which finds a grammar for any language a transcript carries. One instance is shared by every
 * Chat, so they share one Shiki module and the grammars it has loaded.
 *
 * `#default-code-highlighter` (in `package.json`) resolves to this module, and to
 * `./explicit-code-highlighter.ts` under the `explicit-code-highlighter` build condition, so an
 * application that names its own grammars through `codeHighlighter` bundles none of Shiki's
 * complete registries.
 */
export const defaultCodeHighlighter: Highlighter | undefined = fullShikiHighlighter();
