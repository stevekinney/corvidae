/**
 * Exact-source Markdown runs for the editable source backdrop. Every segment
 * retains the characters it represents, so the painted backdrop and textarea
 * keep identical line breaks, selection offsets, and caret positions.
 */
type SourceHighlightKind = 'text' | 'heading-marker' | 'heading' | 'marker' | 'code';

export type SourceHighlightSegment = {
  readonly kind: SourceHighlightKind;
  readonly text: string;
};

function push(segments: SourceHighlightSegment[], kind: SourceHighlightKind, text: string): void {
  if (text === '') return;
  const previous = segments.at(-1);
  if (kind === 'text' && previous?.kind === 'text') {
    segments[segments.length - 1] = { kind: 'text', text: `${previous.text}${text}` };
    return;
  }
  segments.push({ kind, text });
}

function inlineSegments(line: string): SourceHighlightSegment[] {
  const segments: SourceHighlightSegment[] = [];
  const pattern = /(`)([^`\n]+)(`)/g;
  let cursor = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index;
    push(segments, 'text', line.slice(cursor, index));
    push(segments, 'marker', match[1] ?? '');
    push(segments, 'code', match[2] ?? '');
    push(segments, 'marker', match[3] ?? '');
    cursor = index + match[0].length;
  }
  push(segments, 'text', line.slice(cursor));
  return segments;
}

/**
 * Highlights headings and inline code while preserving the original Markdown
 * byte-for-byte. It is intentionally a source treatment, not a parser or
 * renderer: malformed Markdown remains visible and editable as entered.
 */
export function highlightMarkdownSource(source: string): readonly SourceHighlightSegment[] {
  const segments: SourceHighlightSegment[] = [];
  for (const [index, line] of source.split('\n').entries()) {
    if (index > 0) push(segments, 'text', '\n');
    const heading = /^( {0,3})(#{1,6})([ \t]+)(.*)$/.exec(line);
    if (heading) {
      push(segments, 'text', heading[1] ?? '');
      push(segments, 'heading-marker', heading[2] ?? '');
      push(segments, 'text', heading[3] ?? '');
      push(segments, 'heading', heading[4] ?? '');
    } else {
      for (const segment of inlineSegments(line)) push(segments, segment.kind, segment.text);
    }
  }
  return segments;
}
