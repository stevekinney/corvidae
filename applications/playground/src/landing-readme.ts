import { join } from 'node:path';

import { initializeHighlighter, renderMarkdown } from '@lostgradient/markdown';

import { PLAYGROUND_ROOT } from './playground-paths.ts';
import { wrapReadmeTables } from './readme-tables.ts';
import { repositorySourceHref, rewriteRelativeRenderedMarkdownLinks } from './repository-links.ts';

export function rewriteRepositoryRelativeReadmeLinks(html: string): string {
  return rewriteRelativeRenderedMarkdownLinks(html, (href) => repositorySourceHref('', href));
}

/**
 * The landing hero owns the document's sole top-level heading. The landing README
 * (`src/landing.md`) starts with the same title, so leaving its rendered H1 in the prose would
 * expose duplicate H1s before and after hydration. Remove that leading source
 * title structurally rather than concealing it with CSS.
 */
function omitLandingReadmeTitle(html: string): string {
  return html.replace(/^\s*<h1\b[^>]*>.*?<\/h1>\s*/is, '');
}

export async function renderLandingReadmeHtml(): Promise<string> {
  await initializeHighlighter();
  const markdown = await Bun.file(join(PLAYGROUND_ROOT, 'src', 'landing.md')).text();
  const rendered = renderMarkdown(markdown);
  if (rendered.hadUnsafeContent) {
    throw new Error(
      'Landing README rendering stripped unsafe content. Update src/landing.md to remove raw HTML, unsafe URLs, or other sanitizer-blocked content.',
    );
  }
  return wrapReadmeTables(
    omitLandingReadmeTitle(rewriteRepositoryRelativeReadmeLinks(rendered.html)),
  );
}
