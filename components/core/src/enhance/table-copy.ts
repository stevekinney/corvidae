import { COPIED_MESSAGE } from '@lostgradient/copy-button/components/copy-button/copy-messages.ts';
import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';

import { createCopyControl, type CopyControl } from './copy-control.ts';

/** What sits in a cell and is not its value: header actions, decoration and unshown choices. */
const NOT_A_VALUE = '.cinder-table__header-actions, [aria-hidden="true"], datalist';
/** A field that holds a password, or one that shows it while its reveal button is pressed. */
const SECRET = '[type="password" i], [autocomplete*="password" i]';
/** Input types whose value is not what the field shows. */
const NOT_SHOWN = new Set(['button', 'file', 'hidden', 'image', 'reset', 'submit']);
const SELECTION = '.cinder-table__cell--selection, .cinder-table__header-cell--selection';
/** What is read apart from the text beside it. Inline markup is not, so a word stays whole. */
const APART =
  'br, p, div, ul, ol, li, dl, dt, dd, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, figcaption, table, caption, tr, th, td, hr, section, article, header, footer, .cinder-table__cell-detail';

/** A cell's place in its section's grid, and its text in the lines it is read in. */
type Cell = { lines: string[]; header: boolean; column: number; columns: number; rows: number };
type Row = { section: string; cells: Cell[]; width: number };

/** A checkbox, radio or switch in words, or `null` for anything else. */
function stateOf(control: Element): string | null {
  const role = control.getAttribute('role');
  const type = control instanceof HTMLInputElement ? control.type : null;
  if (type !== 'checkbox' && type !== 'radio') {
    if (role !== 'switch' && role !== 'checkbox' && role !== 'radio') return null;
  }
  const aria = control.getAttribute('aria-checked');
  const mixed = control instanceof HTMLInputElement ? control.indeterminate : aria === 'mixed';
  const checked = control instanceof HTMLInputElement ? control.checked : aria === 'true';
  if (role === 'switch') return checked ? 'On' : 'Off';
  if (type === 'radio' || role === 'radio') return checked ? 'Selected' : 'Not selected';
  if (mixed) return 'Mixed';
  return checked ? 'Checked' : 'Unchecked';
}

/**
 * What a form control shows now, which its child text does not say, or `null` for an element that
 * is read as its text.
 */
function valueOf(element: Element): string | null {
  const state = stateOf(element);
  const field =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement;
  if (!field) return state;
  // A hidden control is there for its form, as `Toggle`'s is behind its button.
  if (element.hasAttribute('hidden') || element.matches(SECRET)) return '';
  if (element instanceof HTMLSelectElement) {
    return Array.from(element.selectedOptions, (option) => option.textContent?.trim()).join(', ');
  }
  if (element instanceof HTMLInputElement && NOT_SHOWN.has(element.type)) return '';
  return state ?? element.value;
}

function linesOf(cell: Element): string[] {
  let text = '';
  const read = (node: Node): void => {
    if (node instanceof Text) text += node.data.replace(/\s+/g, ' ');
    if (!(node instanceof Element) || node.matches(NOT_A_VALUE)) return;
    const value = valueOf(node);
    if (value !== null) {
      // Apart from a label beside it, on the lines it holds.
      if (value !== '') text += ` ${value.replace(/[^\S\n]+/g, ' ')} `;
      return;
    }
    const apart = node.matches(APART) || getComputedStyle(node).display === 'block';
    if (apart) text += '\n';
    for (const child of node.childNodes) read(child);
    if (apart) text += '\n';
  };
  for (const child of cell.childNodes) read(child);
  return text
    .split('\n')
    .map((line) => line.replace(/ +/g, ' ').trim())
    .filter(Boolean);
}

/** A section's rows with each cell in the column a browser draws it in, under the spans above it. */
function placeRows(section: string, rows: readonly HTMLTableRowElement[]): Row[] {
  const taken = rows.map(() => new Set<number>());
  return rows.flatMap((row, index) => {
    const covered = taken[index]!;
    let column = 0;
    const cells = Array.from(row.cells)
      .filter((cell) => !cell.matches(SELECTION))
      .map((cell) => {
        while (covered.has(column)) column += 1;
        const columns = cell.colSpan || 1;
        // A span stops with its section, and `rowspan="0"` runs to the end of it.
        const left = rows.length - index;
        const spanned =
          cell.getAttribute('rowspan') === '0' ? left : Math.min(cell.rowSpan || 1, left);
        for (let down = 0; down < spanned; down += 1) {
          for (let across = 0; across < columns; across += 1)
            taken[index + down]!.add(column + across);
        }
        const placed = {
          lines: linesOf(cell),
          header: cell.tagName === 'TH',
          column,
          columns,
          rows: spanned,
        };
        column += columns;
        return placed;
      });
    const width = covered.size === 0 ? 0 : Math.max(...covered) + 1;
    return width === 0 ? [] : [{ section, cells, width }];
  });
}

function readRows(table: HTMLTableElement): Row[] {
  const sections = new Map<Element | null, HTMLTableRowElement[]>();
  for (const row of table.rows) {
    const rows = sections.get(row.parentElement);
    if (rows) rows.push(row);
    else sections.set(row.parentElement, [row]);
  }
  return Array.from(sections, ([section, rows]) =>
    placeRows(section?.tagName.toLowerCase() ?? 'tbody', rows),
  ).flat();
}

/** A web address, which GitHub's Markdown links as written, so a backslash in it would show. */
const ADDRESS = /((?:https?:\/\/|www\.)[^\s<|]+)/;
/** What Markdown would read as formatting. An underscore inside a word is not. */
const FORMATTING = /[\\`*~<[\]]|&(?=#?\w+;)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;

const escapeMarkdown = (text: string): string =>
  text
    .split(ADDRESS)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(FORMATTING, '\\$&')))
    .join('')
    .replaceAll('|', '\\|');

function toMarkdown(rows: readonly Row[]): string {
  const width = Math.max(1, ...rows.map((row) => row.width));
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  const filled = (value: string): string[] => Array.from({ length: width }, () => value);
  const lines = rows.map((row) => {
    const values = filled('');
    for (const cell of row.cells) values[cell.column] = escapeMarkdown(cell.lines.join(' '));
    return line(values);
  });
  // Markdown has no table without a header row, so a table with none gets an empty one.
  if (rows[0]?.section !== 'thead') lines.unshift(line(filled('')));
  lines.splice(1, 0, line(filled('---')));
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
        return `<${name}${span}>${cell.lines.map(escapeHtml).join('<br>')}</${name}>`;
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
