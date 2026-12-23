import { join } from 'node:path';

import { initializeHighlighter, renderMarkdown } from '@lostgradient/markdown';

import type { ProseContent } from './native-document-data.ts';
import { PLAYGROUND_ROOT } from './playground-paths.ts';
import { wrapReadmeTables } from './readme-tables.ts';
import { repositorySourceHref, rewriteRelativeRenderedMarkdownLinks } from './repository-links.ts';

/** The pages written in Markdown, each with its address and the title and lede its hero shows. */
const PROSE_DOCUMENTS = {
  guide: {
    file: 'landing.md',
    path: '/guide',
    title: 'Guide',
    lede: 'Install Cinder, load its styles, and import the components you need.',
  },
  mcpServer: {
    file: 'mcp-server.md',
    path: '/mcp-server',
    title: 'MCP server',
    lede: 'Let your coding agent look up Cinder’s components, guidance and design tokens.',
  },
} as const;

export type ProseDocumentName = keyof typeof PROSE_DOCUMENTS;

function rewriteRepositoryRelativeReadmeLinks(html: string): string {
  return rewriteRelativeRenderedMarkdownLinks(html, (href) => repositorySourceHref('', href));
}

/**
 * The page's hero owns the document's sole top-level heading. Each Markdown file starts with its
 * own title, so leaving its rendered H1 in the prose would expose duplicate H1s before and after
 * hydration. Remove that leading source title structurally rather than concealing it with CSS.
 */
function omitLeadingTitle(html: string): string {
  return html.replace(/^\s*<h1\b[^>]*>.*?<\/h1>\s*/is, '');
}

export async function renderProseDocument(name: ProseDocumentName): Promise<ProseContent> {
  const { file, path, title, lede } = PROSE_DOCUMENTS[name];
  await initializeHighlighter();
  const markdown = await Bun.file(join(PLAYGROUND_ROOT, 'src', file)).text();
  const rendered = renderMarkdown(markdown);
  if (rendered.hadUnsafeContent) {
    throw new Error(
      `Rendering src/${file} stripped unsafe content. Remove its raw HTML, unsafe URLs, or other sanitizer-blocked content.`,
    );
  }
  // The page keeps Markdown's highlighted fences. Break long paths at a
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
  return {
    path,
    title,
    lede,
    html: wrapReadmeTables(omitLeadingTitle(rewriteRepositoryRelativeReadmeLinks(html))),
    codeBlocks: rendered.codeBlocks,
  };
}
