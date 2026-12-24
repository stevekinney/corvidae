/**
 * What a script reads to copy the source of a code block that has not hydrated.
 *
 * The page already holds the code, so the server does not write it twice. `readCopySource` rebuilds
 * it from the block's text, and `describeCopySource` runs the same rebuilding while the block is
 * rendered, so it knows what the rebuilt text loses: a final newline or CRLF line endings are noted
 * in a few bytes, and only code the text cannot give back exactly is carried whole. The two halves
 * live together because each is wrong without the other.
 */

/** Marks a copyable block, and says what the text loses: `''`, `newline`, `crlf` or both. */
const MARK = 'data-cinder-copy';
/** The source as JSON, on a block whose text cannot give it back. */
const SOURCE = 'data-cinder-copy-source';

/** The attributes a copyable block carries. */
export type CopySourceAttributes = { [MARK]: string; [SOURCE]?: string };

/** The line endings an HTML parser leaves: CR and CRLF both arrive as LF. */
const parsedLineEndings = (text: string): string => text.replace(/\r\n?/g, '\n');

const joinLines = (lines: readonly string[]): string =>
  lines.map((line) => parsedLineEndings(line).replace(/\n$/, '')).join('\n');

/** The differences between the block's text and its source that a mark can state. */
const marks: readonly [mark: string, apply: (text: string) => string][] = [
  ['', (text) => text],
  ['newline', (text) => `${text}\n`],
  ['crlf', (text) => text.replaceAll('\n', '\r\n')],
  ['newline crlf', (text) => `${text}\n`.replaceAll('\n', '\r\n')],
];

const namedReferences = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

/**
 * The text a browser would read from the `<code>` of highlighted HTML, or `null` where this cannot
 * say for certain. A wrong `null` costs a second copy of the source; a wrong string would copy the
 * wrong code, so anything unfamiliar is `null`.
 */
function textOfHighlightedCode(html: string): string | null {
  const source = parsedLineEndings(html);
  const openings = [...source.matchAll(/<code\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)];
  const [opening] = openings;
  const end = source.toLowerCase().lastIndexOf('</code>');
  if (opening === undefined || openings.length > 1 || end < 0) return null;
  const inner = source
    .slice(opening.index + opening[0].length, end)
    .replace(/<!--[\s\S]*?-->/g, '');
  if (/<(?:script|style|template|!)/i.test(inner)) return null;

  let unknown = false;
  const text = inner
    .replace(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z\d]*)(;?)/gi, (reference, name: string, semi: string) => {
      const point = name.startsWith('#')
        ? Number(name[1]?.toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1))
        : undefined;
      // The parser remaps NUL, CR and the C1 range, so those are left to it.
      const plain =
        point !== undefined &&
        (point === 9 || point === 10 || (point >= 32 && point < 127) || point > 159) &&
        point <= 0x10ffff;
      const value = plain ? String.fromCodePoint(point) : namedReferences.get(name);
      if (semi === '' || value === undefined) unknown = true;
      return value ?? reference;
    });
  return unknown ? null : text;
}

/**
 * The attributes of a copyable block. `html` is the highlighted HTML the block draws, if it draws
 * any; `lines` are the plain code's lines, if it draws one element for each.
 */
export function describeCopySource(
  code: string,
  html: string | null,
  lines: readonly string[] | null,
): CopySourceAttributes {
  const text =
    html !== null
      ? textOfHighlightedCode(html)
      : lines !== null
        ? joinLines(lines)
        : parsedLineEndings(code);
  // The parser drops a NUL, which no mark can put back.
  const mark =
    text === null || code.includes('\0')
      ? undefined
      : marks.find(([, apply]) => apply(text) === code)?.[0];
  return mark === undefined ? { [MARK]: '', [SOURCE]: JSON.stringify(code) } : { [MARK]: mark };
}

/** The source of a copyable block, read from its markup. */
export function readCopySource(block: Element): string {
  const carried = block.getAttribute(SOURCE);
  if (carried !== null) return String(JSON.parse(carried));
  const viewport = block.querySelector(':scope > .cinder-code-block__viewport');
  const code = viewport?.querySelector('code');
  if (!viewport || !code) return '';
  let text: string;
  if (viewport.querySelector(':scope > .cinder-code-block__highlighted')) {
    // The highlighter's own markup, without the notes `CodeBlock` puts between its lines.
    const written = [...code.childNodes].filter(
      (node) => !(node instanceof Element && node.matches('.cinder-code-block__annotation')),
    );
    text = parsedLineEndings(written.map((node) => node.textContent ?? '').join(''));
  } else {
    const lines = [...code.querySelectorAll(':scope > .cinder-code-block__line')];
    text =
      lines.length > 0
        ? joinLines(lines.map((line) => line.textContent ?? ''))
        : parsedLineEndings(code.textContent ?? '');
  }
  const mark = block.getAttribute(MARK) ?? '';
  return (marks.find(([name]) => name === mark) ?? marks[0]!)[1](text);
}
