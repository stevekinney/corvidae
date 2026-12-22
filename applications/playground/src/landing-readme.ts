import { join } from 'node:path';

import { initializeHighlighter, renderMarkdown } from '@lostgradient/markdown';

import { PLAYGROUND_ROOT } from './playground-paths.ts';
import { wrapReadmeTables } from './readme-tables.ts';
import { repositorySourceHref, rewriteRelativeRenderedMarkdownLinks } from './repository-links.ts';

function rewriteRepositoryRelativeReadmeLinks(html: string): string {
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
  // The landing page keeps Markdown's highlighted fences. Break long paths at a
  // slash before the browser has to split a word or strand a closing semicolon.
  // A word-break opportunity adds no character to the copied sample.
  const html = new HTMLRewriter()
    .on('pre code', {
      text(chunk) {
        if (chunk.text.includes('/'))
          chunk.replace(chunk.text.replaceAll('/', '/<wbr>'), { html: true });
      },
    })
    .transform(rendered.html);
  return wrapReadmeTables(omitLandingReadmeTitle(rewriteRepositoryRelativeReadmeLinks(html)));
}
