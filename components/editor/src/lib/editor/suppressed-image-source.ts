import { renderMarkdown } from '@lostgradient/markdown';

/**
 * Whether the Markdown renderer's `suppressRemoteImages` holds this destination back. The renderer
 * is asked, so the surface and a rendered preview can never disagree about what is remote.
 */
export function isSuppressedImageSource(source: string): boolean {
  // Written as a Markdown destination that reads back as `source`.
  const destination = Array.from(source)
    .filter((character) => character >= ' ' && character !== '\u007f')
    .join('')
    .replaceAll('&', '&amp;')
    .replace(/[\\<>]/g, '\\$&');
  const { html } = renderMarkdown(`![](<${destination}>)`, { suppressRemoteImages: true });
  return !html.includes('<img');
}
