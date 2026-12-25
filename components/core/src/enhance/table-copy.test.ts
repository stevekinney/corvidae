/// <reference lib="dom" />
/**
 * What a copied table reads as, in both formats: cell text that stays apart, spans that stay in
 * their columns and Markdown that a parser reads back as written (COR-3482).
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { renderMarkdown } from '@lostgradient/markdown';
import { setupHappyDom, waitUntil } from '@lostgradient/testing';

setupHappyDom();

const { addTableCopy } = await import('./table-copy.ts');

type Copied = { markdown: string; html: string };

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');

afterEach(() => {
  document.body.innerHTML = '';
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  if (originalItem) Object.defineProperty(globalThis, 'ClipboardItem', originalItem);
});

/** Presses the table's Copy and reads what reached the clipboard. */
async function copy(markup: string, change?: (table: HTMLTableElement) => void): Promise<Copied> {
  let parts: Record<string, Blob> | undefined;
  Object.defineProperty(globalThis, 'ClipboardItem', {
    configurable: true,
    value: function (this: { parts: Record<string, Blob> }, given: Record<string, Blob>) {
      this.parts = given;
    },
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      write: async ([item]: { parts: Record<string, Blob> }[]) => {
        parts = item?.parts;
      },
      writeText: async () => {},
    },
  });
  document.body.innerHTML = `<table class="cinder-table">${markup}</table>`;
  const table = document.querySelector('table')!;
  change?.(table);
  const remove = addTableCopy([table]);
  document.querySelector<HTMLButtonElement>('button[data-cinder-enhance="table"]')!.click();
  await waitUntil(() => parts !== undefined);
  const read = async (type: string): Promise<string> => {
    const blob = parts![type]!;
    return blob.text();
  };
  const copied = { markdown: await read('text/plain'), html: await read('text/html') };
  remove();
  return copied;
}

/** The cells of a Markdown table as a parser reads them, row by row. */
function parsed(markdown: string): string[][] {
  const holder = document.createElement('div');
  holder.innerHTML = renderMarkdown(markdown).html;
  return Array.from(holder.querySelectorAll('tr'), (row) =>
    Array.from(row.querySelectorAll('th, td'), (cell) => cell.textContent ?? ''),
  );
}

const body = (...rows: string[]): string =>
  `<tbody>${rows.map((row) => `<tr>${row}</tr>`).join('')}</tbody>`;
const cells = (...values: string[]): string => values.map((value) => `<td>${value}</td>`).join('');

describe('the text of a cell', () => {
  const markup = body(
    cells('Ada<span class="cinder-table__cell-detail">Engineer</span>', 'one<br>two'),
    cells('<p>first</p><p>second</p>', '<div>up</div><div>down</div>'),
    cells('un<strong>believ</strong><em>able</em>', 'x<sup>2</sup> <code>a</code>b'),
  );

  test('keeps detail, line breaks and blocks apart, and words whole, in Markdown', async () => {
    const { markdown } = await copy(markup);
    expect(parsed(markdown).slice(1)).toEqual([
      ['Ada Engineer', 'one two'],
      ['first second', 'up down'],
      ['unbelievable', 'x2 ab'],
    ]);
  });

  test('keeps them on their own lines in HTML', async () => {
    const { html } = await copy(markup);
    expect(html).toContain('<td>Ada<br>Engineer</td><td>one<br>two</td>');
    expect(html).toContain('<td>first<br>second</td><td>up<br>down</td>');
    expect(html).toContain('<td>unbelievable</td><td>x2 ab</td>');
  });
});

describe('spans in Markdown', () => {
  const grid = async (markup: string): Promise<string[][]> => {
    const { markdown } = await copy(markup);
    return parsed(markdown);
  };
  const head = '<thead><tr><th>Region</th><th>Sales</th></tr></thead>';

  test('leaves the column a rowspan covers empty in the rows below', async () => {
    expect(await grid(head + body('<td rowspan="2">West</td><td>1</td>', cells('2')))).toEqual([
      ['Region', 'Sales'],
      ['West', '1'],
      ['', '2'],
    ]);
  });

  test('covers a block of rows and columns', async () => {
    const markup = body(
      '<td rowspan="2" colspan="2">both</td><td>a</td>',
      cells('b'),
      cells('c', 'd', 'e'),
    );
    const rows = await grid(markup);
    expect(rows.slice(1)).toEqual([
      ['both', '', 'a'],
      ['', '', 'b'],
      ['c', 'd', 'e'],
    ]);
  });

  test('places spans in the header', async () => {
    const markup = `<thead><tr><th rowspan="2">Name</th><th colspan="2">Sales</th></tr><tr><th>Q1</th><th>Q2</th></tr></thead>${body(cells('Ada', '1', '2'))}`;
    expect(await grid(markup)).toEqual([
      ['Name', 'Sales', ''],
      ['', 'Q1', 'Q2'],
      ['Ada', '1', '2'],
    ]);
  });

  test('stops a span at the last row of its group', async () => {
    const markup = `${head}${body('<td rowspan="9">West</td><td>1</td>')}<tfoot><tr>${cells('Total', '1')}</tr></tfoot>`;
    const { markdown, html } = await copy(markup);
    expect(parsed(markdown).slice(1)).toEqual([
      ['West', '1'],
      ['Total', '1'],
    ]);
    expect(html).not.toContain('rowspan');
  });

  test('runs rowspan="0" to the end of its group', async () => {
    const markup = head + body('<td rowspan="0">West</td><td>1</td>', cells('2'), cells('3'));
    const { markdown, html } = await copy(markup);
    expect(parsed(markdown).slice(1)).toEqual([
      ['West', '1'],
      ['', '2'],
      ['', '3'],
    ]);
    expect(html).toContain('<td rowspan="3">West</td>');
  });

  test('keeps a row that a span covers whole, and pads uneven rows', async () => {
    const markup = body('<td rowspan="2">only</td>', '', cells('a', 'b', 'c'));
    const rows = await grid(markup);
    expect(rows.slice(1)).toEqual([
      ['only', '', ''],
      ['', '', ''],
      ['a', 'b', 'c'],
    ]);
  });
});

describe('Markdown characters in a cell', () => {
  const values = [
    'Array<string>',
    '<b>not bold</b>',
    '*stars* and _lines_',
    '`ticks`',
    'a|b \\ c\\|d',
    '[text](https://example.com)',
    '~~struck~~ &amp;',
    'snake_case_name',
    'https://example.com/a_b_c',
  ];

  test('reads back as written', async () => {
    const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const { markdown } = await copy(body(...values.map((value) => cells(escape(value)))));
    expect(
      parsed(markdown)
        .slice(1)
        .map(([value]) => value),
    ).toEqual(values);
  });
});

describe('a form control in a cell', () => {
  const read = async (
    markup: string,
    change?: (table: HTMLTableElement) => void,
  ): Promise<string> => {
    const { markdown } = await copy(body(cells(markup)), change);
    return parsed(markdown)[1]![0]!;
  };
  const input = (table: HTMLTableElement) => table.querySelector('input')!;

  test.each(['text', 'search', 'email', 'url', 'tel', 'number', 'date', 'time'])(
    'is read as its current value, type %s',
    async (type) => {
      const values: Record<string, string> = {
        number: '42',
        date: '2026-12-24',
        time: '09:30',
        email: 'ada@example.com',
        url: 'https://example.com',
      };
      const value = values[type] ?? 'typed';
      const changed = await read(`<input type="${type}">`, (table) => {
        input(table).value = value;
      });
      expect(changed).toBe(value);
    },
  );

  test('is read as what a textarea holds now, on its lines', async () => {
    const { html } = await copy(body(cells('<textarea>before</textarea>')), (table) => {
      table.querySelector('textarea')!.value = 'first\nsecond';
    });
    expect(html).toContain('<td>first<br>second</td>');
  });

  test("is read as a select's chosen option, or options", async () => {
    const options = '<option>Small</option><option>Medium</option><option>Large</option>';
    expect(
      await read(`<select>${options}</select>`, (table) => {
        table.querySelector('select')!.selectedIndex = 1;
      }),
    ).toBe('Medium');
    expect(
      await read(
        '<select multiple><option selected>Small</option><option>Medium</option><option selected>Large</option></select>',
      ),
    ).toBe('Small, Large');
  });

  test('says whether a checkbox, radio or switch is set', async () => {
    expect(await read('<input type="checkbox" checked>')).toBe('Checked');
    expect(await read('<input type="checkbox">')).toBe('Unchecked');
    expect(
      await read('<input type="checkbox">', (table) => {
        input(table).indeterminate = true;
      }),
    ).toBe('Mixed');
    expect(await read('<label><input type="radio" checked> Small</label>')).toBe('Selected Small');
    expect(await read('<input type="radio">')).toBe('Not selected');
    expect(await read('<input type="checkbox" role="switch" checked>')).toBe('On');
    expect(await read('<button role="switch" aria-checked="false"><span></span></button>')).toBe(
      'Off',
    );
    expect(await read('<div role="checkbox" aria-checked="mixed"></div>')).toBe('Mixed');
    // Cinder's `Toggle`: the button is the control, and the hidden input is only for its form.
    expect(
      await read(
        '<button role="switch" aria-checked="true"></button><input type="checkbox" hidden>',
      ),
    ).toBe('On');
  });

  test('never gives away a password', async () => {
    const markup = [
      '<input type="password" value="hunter2">',
      // A password shown by its reveal button is a text field until it is hidden again.
      '<input type="text" autocomplete="current-password" value="hunter2">',
      '<input type="text" autocomplete="new-password" value="hunter2">',
    ];
    const { markdown, html } = await copy(body(cells(...markup)));
    expect(markdown).not.toContain('hunter2');
    expect(html).not.toContain('hunter2');
  });

  test('reads nothing for a hidden or file field, or from a button input', async () => {
    const markup = [
      '<input type="hidden" value="token">',
      '<input type="file">',
      '<input type="submit" value="Save">',
      '<input value="unseen" hidden>',
      '<button>Edit</button>',
    ];
    const { markdown } = await copy(body(cells(...markup)));
    expect(parsed(markdown)[1]).toEqual(['', '', '', '', 'Edit']);
  });
});
