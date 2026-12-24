import { COPIED_MESSAGE } from '@lostgradient/copy-button/components/copy-button/copy-messages.ts';
import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';

import { createCopyControl, type CopyControl } from './copy-control.ts';

/** What sits in a cell and is not its value: header actions and decoration. */
const NOT_A_VALUE = '.cinder-table__header-actions, [aria-hidden="true"]';
const SELECTION = '.cinder-table__cell--selection, .cinder-table__header-cell--selection';

type Cell = { text: string; header: boolean; columns: number; rows: number };
type Row = { section: string; cells: Cell[] };

function readRows(table: HTMLTableElement): Row[] {
  return Array.from(table.rows, (row) => ({
    section: row.parentElement?.tagName.toLowerCase() ?? 'tbody',
    cells: Array.from(row.cells)
      .filter((cell) => !cell.matches(SELECTION))
      .map((cell) => {
        const clone = cell.cloneNode(true);
        if (clone instanceof Element) {
          for (const part of clone.querySelectorAll(NOT_A_VALUE)) part.remove();
        }
        return {
          text: (clone.textContent ?? '').replace(/\s+/g, ' ').trim(),
          header: cell.tagName === 'TH',
          columns: cell.colSpan || 1,
          rows: cell.rowSpan || 1,
        };
      }),
  })).filter((row) => row.cells.length > 0);
}

function toMarkdown(rows: readonly Row[]): string {
  const grid = rows.map((row) =>
    row.cells.flatMap((cell) => [
      cell.text.replaceAll('\\', '\\\\').replaceAll('|', '\\|'),
      ...Array.from({ length: cell.columns - 1 }, () => ''),
    ]),
  );
  const width = Math.max(1, ...grid.map((cells) => cells.length));
  const line = (cells: readonly string[]): string =>
    `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
  const lines = grid.map(line);
  // Markdown has no table without a header row, so a table with none gets an empty one.
  if (rows[0]?.section !== 'thead') lines.unshift(line([]));
  lines.splice(1, 0, line(Array.from({ length: width }, () => '---')));
  return lines.join('\n');
}

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * Plain table markup with its own borders, for a document that knows nothing of Cinder's. The
 * borders are attributes: a browser parses what it puts on the clipboard under the page's policy,
 * which refuses a `style` attribute.
 */
function toHtml(rows: readonly Row[]): string {
  const sections = rows.reduce<Row[][]>((groups, row) => {
    const last = groups.at(-1);
    if (last?.[0]?.section === row.section) last.push(row);
    else groups.push([row]);
    return groups;
  }, []);
  const markup = sections.map((group) => {
    const tag = group[0]?.section ?? 'tbody';
    const inner = group.map((row) => {
      const cells = row.cells.map((cell) => {
        const name = cell.header ? 'th' : 'td';
        const span =
          (cell.columns > 1 ? ` colspan="${cell.columns}"` : '') +
          (cell.rows > 1 ? ` rowspan="${cell.rows}"` : '');
        return `<${name}${span}>${escapeHtml(cell.text)}</${name}>`;
      });
      return `<tr>${cells.join('')}</tr>`;
    });
    return `<${tag}>${inner.join('')}</${tag}>`;
  });
  return `<table border="1" cellpadding="8" cellspacing="0">${markup.join('')}</table>`;
}

/** Adds a Copy above each table, which copies it as Markdown text and as HTML. */
export function addTableCopy(tables: Element[]): () => void {
  const added: { bar: HTMLElement; control: CopyControl }[] = [];
  for (const table of tables) {
    if (!(table instanceof HTMLTableElement)) continue;
    const anchor = table.closest('.cinder-table-container') ?? table;
    if (anchor.previousElementSibling?.matches('.cinder-table-copy')) continue;
    const caption = table.caption?.textContent?.trim();
    const control = createCopyControl({
      kind: 'table',
      label: caption ? `Copy table: ${caption}` : 'Copy table',
      copiedMessage: COPIED_MESSAGE,
      copy: () => {
        const rows = readRows(table);
        return copyToClipboard(toMarkdown(rows), { html: toHtml(rows) });
      },
    });
    const bar = document.createElement('div');
    bar.className = 'cinder-table-copy';
    bar.append(...control.nodes);
    anchor.before(bar);
    added.push({ bar, control });
  }
  return () => {
    for (const { bar, control } of added) {
      control.remove();
      bar.remove();
    }
  };
}
