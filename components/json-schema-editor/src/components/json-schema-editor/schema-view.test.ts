/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: SchemaView } = await import('./json-schema-editor.svelte');
const { longValuesSchema, notifySchema, searchToolSchema, workflowSchema } =
  await import('./schema-view-test-support.ts');

afterEach(() => cleanup());

const refundSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['orderId', 'customer'],
  properties: {
    orderId: { type: 'string', description: 'The order to refund.' },
    refundAmount: { type: 'number' },
    customer: {
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string', description: 'Where the receipt goes.' },
        loyaltyTier: { type: 'string' },
      },
    },
  },
};

/** The rows of the grid, each as its label, its type mark, and whether it carries the required dot. */
function readRows(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll('[role="row"]:not(.cinder-schema-view__row--header)'),
  ).map((row) => ({
    label: row.querySelector('.cinder-schema-view__label')?.textContent,
    type: row.querySelector('.cinder-schema-view__type')?.textContent,
    required: row.querySelector('[role="img"][aria-label="Required"]') !== null,
    description: row.querySelector('.cinder-schema-view__description')?.textContent ?? '',
    depth: row.getAttribute('data-cinder-depth'),
    startsOptional: row.hasAttribute('data-cinder-group-start'),
  }));
}

describe('SchemaView', () => {
  test('renders Field, Type and Description as one table with a header row', () => {
    const { container, getByRole, getAllByRole } = render(SchemaView, {
      readonly: true,
      schema: refundSchema,
      label: 'Refund input',
    });

    // The region is named for what the schema describes, and holds one table.
    expect(getByRole('region', { name: 'Refund input' })).not.toBeNull();
    expect(getByRole('table', { name: 'Refund input' })).not.toBeNull();
    expect(getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Field',
      'Type',
      'Description',
    ]);
    // Every row has the three cells the header names.
    const rows = Array.from(
      container.querySelectorAll('[role="row"]:not(.cinder-schema-view__row--header)'),
    );
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.querySelectorAll('[role="rowheader"], [role="cell"]')).toHaveLength(3);
    }
  });

  test('lists required fields first, marks them with a dot, and indents nested fields', () => {
    const { container } = render(SchemaView, { readonly: true, schema: refundSchema });
    expect(readRows(container)).toEqual([
      {
        label: 'Order ID',
        type: 'text',
        required: true,
        description: 'The order to refund.',
        depth: '0',
        startsOptional: false,
      },
      {
        label: 'Customer',
        type: 'object',
        required: true,
        description: '',
        depth: '0',
        startsOptional: false,
      },
      {
        label: 'Email',
        type: 'text',
        required: true,
        description: 'Where the receipt goes.',
        depth: '1',
        startsOptional: false,
      },
      {
        label: 'Loyalty tier',
        type: 'text',
        required: false,
        description: '',
        depth: '1',
        startsOptional: false,
      },
      {
        label: 'Refund amount',
        type: 'number',
        required: false,
        description: '',
        depth: '0',
        startsOptional: true,
      },
    ]);
  });

  test('a parent folds its nested fields away and back with its fold control', async () => {
    const { container, getByRole } = render(SchemaView, { readonly: true, schema: refundSchema });
    const fold = getByRole('button', { name: 'Hide the fields of Customer' });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(fold);
    expect(readRows(container).map((row) => row.label)).toEqual([
      'Order ID',
      'Customer',
      'Refund amount',
    ]);
    const show = getByRole('button', { name: 'Show the fields of Customer' });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(show);
    expect(readRows(container)).toHaveLength(5);
    // A field with no nested fields has no fold control.
    expect(container.querySelectorAll('.cinder-schema-view__fold')).toHaveLength(1);
  });

  test('each row leads with its label and a type mark of its kind', () => {
    const { container } = render(SchemaView, { readonly: true, schema: refundSchema });
    const label = requiredInstance(
      container.querySelector('.cinder-schema-view__label'),
      HTMLElement,
    );
    expect(label.textContent).toBe('Order ID');
    const marks = Array.from(container.querySelectorAll('.cinder-schema-view__type')).map((mark) =>
      mark.getAttribute('data-cinder-kind'),
    );
    expect(marks).toEqual(['text', 'object', 'text', 'text', 'number']);
  });

  test('uses the known date format as a scalar text field’s type mark', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: { type: 'object', properties: { since: { type: 'string', format: 'date' } } },
    });
    const type = container.querySelector('.cinder-schema-view__type');
    expect(type?.textContent).toBe('date');
    expect(type?.getAttribute('data-cinder-kind')).toBe('text');
    expect(container.querySelector('.cinder-schema-view__facts')?.textContent).toContain(
      'Format: date',
    );
  });

  test('shows allowed values, the default, the format and the limits as quiet facts', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['quick', 'thorough'], default: 'quick' },
          when: { type: 'string', format: 'date-time' },
          count: { type: 'integer', minimum: 1, maximum: 5 },
          tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
        },
      },
    });
    const facts = Array.from(container.querySelectorAll('.cinder-schema-view__facts')).map(
      (element) => element.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(facts).toEqual([
      'One of quick, thorough Default quick',
      'Format: date and time',
      'Whole number 1 to 5',
      'Holds text At most 3 items',
    ]);
  });

  test('never writes the word required in a row: the dot is the mark', () => {
    const { container } = render(SchemaView, { readonly: true, schema: workflowSchema });
    const dots = container.querySelectorAll('[role="img"]');
    for (const dot of Array.from(dots)) expect(dot.textContent).toBe('');
    const visible = Array.from(container.querySelectorAll('[role="row"]'))
      .map((row) => row.textContent)
      .join(' ');
    // The ID description says "Required when there is no title"; no row adds the word itself.
    expect(visible.match(/required/gi)).toHaveLength(1);
  });

  test('puts a single hairline between the required rows and the rest, with nested rows carrying dots', () => {
    const { container } = render(SchemaView, { readonly: true, schema: workflowSchema });
    const rows = readRows(container);
    expect(rows.map((row) => row.label)).toEqual([
      'Steps',
      'Name',
      'Title',
      'Kind',
      'Handler',
      'Trigger',
      'If schedule: Cron',
      'If schedule: Time zone',
      'If schedule: Catch up',
      'If signal: Signal name',
      'Title',
      'Description',
      'ID',
      'Input schema',
      'Output schema',
      'Paused',
    ]);
    expect(rows.filter((row) => row.startsOptional)).toHaveLength(1);
    expect(rows[10]?.startsOptional).toBe(true);
    expect(rows.filter((row) => row.required).map((row) => row.label)).toEqual([
      'Steps',
      'Name',
      'Kind',
      'Trigger',
      'If schedule: Cron',
      'If signal: Signal name',
    ]);
    expect(rows.map((row) => row.type)).toEqual([
      'list',
      'text',
      'text',
      'choice',
      'text',
      'choice',
      'text',
      'text',
      'yes or no',
      'text',
      'text',
      'text',
      'text',
      'any',
      'any',
      'yes or no',
    ]);
  });

  test('has no hairline when every field is required or none is, and no group headers', () => {
    const { container } = render(SchemaView, { readonly: true, schema: notifySchema });
    expect(readRows(container).some((row) => row.startsOptional)).toBe(false);
    const optionalOnly = render(SchemaView, {
      readonly: true,
      schema: { properties: { a: { type: 'string' }, b: { type: 'string' } } },
    });
    expect(readRows(optionalOnly.container).some((row) => row.startsOptional)).toBe(false);
  });

  test('says where a nested row sits for a screen reader without changing its label', () => {
    const { container } = render(SchemaView, { readonly: true, schema: workflowSchema });
    const nested = container.querySelectorAll('[data-cinder-depth="1"]');
    const first = requiredInstance(nested[0], HTMLElement);
    expect(first.querySelector('.cinder-sr-only')?.textContent).toBe('Steps › ');
    expect(first.querySelector('.cinder-schema-view__label')?.textContent).toBe('Name');
    const branch = requiredInstance(
      container.querySelector('[data-cinder-depth="1"]:nth-of-type(7)'),
      HTMLElement,
    );
    expect(branch.querySelector('.cinder-sr-only')?.textContent).toBe('Trigger › ');
  });

  test('shows the first paragraph with a More link only where there is more to say', () => {
    const { container } = render(SchemaView, { readonly: true, schema: workflowSchema });
    const rows = Array.from(
      container.querySelectorAll('[role="row"]:not(.cinder-schema-view__row--header)'),
    );
    const withMore = rows
      .filter((row) => row.querySelector('.cinder-schema-view__toggle') !== null)
      .map((row) => row.querySelector('.cinder-schema-view__label')?.textContent);
    // Top-level Steps, Trigger, Title, Description, ID and Input schema; no nested row; neither
    // Output schema nor Paused.
    expect(withMore).toEqual(['Steps', 'Trigger', 'Title', 'Description', 'ID', 'Input schema']);
    const steps = requiredInstance(rows[0], HTMLElement);
    expect(steps.querySelector('.cinder-schema-view__description')?.textContent).toBe(
      'The work to do, in order.',
    );
  });

  test('More expands the model-facing text in place and turns into Less', async () => {
    const { container, getByRole } = render(SchemaView, { readonly: true, schema: workflowSchema });
    const more = getByRole('button', { name: 'More about Steps' });
    expect(more.textContent).toBe('More');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    const text = requiredInstance(
      container.querySelector(`[id="${more.getAttribute('aria-controls')}"]`),
      HTMLElement,
    );
    // The controlled element is the revealed text itself, and it is really hidden while collapsed.
    expect(text.hidden).toBe(true);
    expect(text.textContent?.trim()).toBe(
      'Each step is an activity or a wait. Steps run top to bottom.',
    );

    await fireEvent.click(more);
    expect(more.textContent).toBe('Less');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(text.hidden).toBe(false);
    // It stays in the description cell, beside the link.
    expect(more.parentElement).toBe(text.parentElement);
    expect(more.parentElement?.getAttribute('role')).toBe('cell');

    // Only that row opened.
    expect(getByRole('button', { name: 'More about Trigger' }).getAttribute('aria-expanded')).toBe(
      'false',
    );

    await fireEvent.click(more);
    expect(more.textContent).toBe('More');
    expect(text.hidden).toBe(true);
  });

  test('a field with no model-facing text has no More link', () => {
    const { queryByRole } = render(SchemaView, { readonly: true, schema: searchToolSchema });
    expect(queryByRole('button', { name: /more about/i })).toBeNull();
  });

  test('lists a choice by its branches, labelled "If <choice>: <field>"', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: notifySchema,
      caption:
        'A branch’s fields indent under their choice and read “If <choice>: <field>”. Only the chosen branch’s required dots apply.',
    });
    const rows = readRows(container);
    expect(rows.map((row) => [row.label, row.type, row.required, row.description])).toEqual([
      ['Notify', 'choice', true, 'Where the summary goes.'],
      ['If email: Address', 'text', true, 'Who receives it.'],
      ['If slack: Channel', 'text', true, 'The channel name, such as #refunds.'],
      ['If webhook: URL', 'text', true, 'Called with the summary as JSON.'],
      ['If webhook: Secret', 'text', false, 'Sent as a header. Never shown again.'],
    ]);
    // The choice names its branches as a quiet fact after its description.
    expect(
      container.querySelector('[role="row"]:nth-child(1) .cinder-schema-view__facts')?.textContent,
    ).toContain('One of email, slack, webhook');
    expect(rows.slice(1).every((row) => row.depth === '1')).toBe(true);
    expect(container.querySelector('.cinder-schema-view__caption')?.textContent).toContain(
      'Only the chosen branch’s required dots apply.',
    );
  });

  test('a long label wraps rather than truncating, keeps the full label as its tooltip, and the dot stays after it', () => {
    const { container } = render(SchemaView, { readonly: true, schema: longValuesSchema });
    const field = requiredInstance(
      container.querySelector('.cinder-schema-view__field'),
      HTMLElement,
    );
    const label = requiredInstance(field.querySelector('.cinder-schema-view__label'), HTMLElement);
    expect(label.title).toBe(label.textContent);
    expect(label.textContent?.length).toBeGreaterThan(40);
    // The asterisk ends the label's own text flow, so a long label never strands it on the first line.
    expect(label.lastElementChild?.getAttribute('aria-label')).toBe('Required');
    const css = readFileSync(new URL('./schema-view.css', import.meta.url), 'utf8');
    const labelRule = /\.cinder-schema-view__label\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(labelRule).toContain('overflow-wrap: break-word');
    expect(labelRule).not.toContain('text-overflow');
  });

  test('the table carries a key to the required asterisk, and a table with no required field has none', () => {
    const { container } = render(SchemaView, { readonly: true, schema: longValuesSchema });
    expect(container.querySelector('.cinder-schema-view__legend')?.textContent?.trim()).toBe(
      'Required',
    );
    cleanup();
    const optional = render(SchemaView, {
      readonly: true,
      schema: { type: 'object', properties: { note: { type: 'string' } } },
    });
    expect(optional.container.querySelector('.cinder-schema-view__legend')).toBeNull();
  });

  test('a value with no spaces is the cell’s text, which the stylesheet lets break anywhere', async () => {
    const { container } = render(SchemaView, { readonly: true, schema: longValuesSchema });
    const values = Array.from(container.querySelectorAll('.cinder-schema-view__value')).map(
      (value) => value.textContent,
    );
    expect(values[0]).toContain('QmVkS3Jvbm9z');
    const css = await Bun.file(new URL('./schema-view.css', import.meta.url)).text();
    const cell = /\.cinder-schema-view__cell\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(cell).toContain('overflow-wrap: anywhere');
    const grid = /\.cinder-schema-view__grid\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    // Only the Field column has a floor, a name's worth past its indent, fold slot and dot; every
    // other track may shrink to nothing, so no cell can widen the grid past its frame.
    expect(grid).toContain('minmax(14rem, 1.2fr)');
    expect(grid).not.toMatch(/minmax\((?!0,|14rem,)/);
  });

  test('restacks the columns on a narrow view by its own width, not the viewport', async () => {
    const css = await Bun.file(new URL('./schema-view.css', import.meta.url)).text();
    const root = /\.cinder-schema-view\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(root).toContain('container-type: inline-size');
    // The table restacks before its 14rem Field floor could be squeezed, by its own frame's width.
    expect(css).toMatch(/@container \(max-inline-size: 44rem\)/);
    const frame = /\.cinder-schema-view__frame\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(frame).toContain('container-type: inline-size');
    expect(css).not.toMatch(/@media \([^)]*(?:max|min)-width/);
    const narrow = css.slice(css.indexOf('@container'));
    expect(narrow).toContain("'field kind'");
    expect(narrow).toContain("'about about'");
    // The type column is capped at half the row, so a long type wraps instead of squeezing the label (row 29i).
    expect(narrow).toContain('fit-content(50%)');
    expect(narrow).not.toMatch(/grid-template-columns: minmax\(0, 1fr\) auto;/);
  });

  test('never dumps the raw schema while the disclosure is closed', () => {
    const { container } = render(SchemaView, { readonly: true, schema: refundSchema });
    expect(container.textContent).not.toContain('$schema');
    expect(container.textContent).not.toContain('"type"');
  });

  test('links the raw schema document, named JSON schema, to its disclosure', async () => {
    const { container } = render(SchemaView, { readonly: true, schema: refundSchema });
    const toggle = container.querySelector('summary')!;
    expect(toggle.textContent?.trim()).toBe('JSON schema');
    expect(toggle.closest('details')?.open).toBe(false);
    expect(container.querySelector('.cinder-json-viewer')).toBeNull();
    await fireEvent.click(toggle);
    expect(toggle.closest('details')?.open).toBe(true);
    const panelId = toggle.getAttribute('aria-controls');
    expect(panelId).not.toBeNull();
    const viewer = container
      .querySelector(`[id="${panelId}"]`)
      ?.querySelector('.cinder-json-viewer');
    expect(viewer).not.toBeNull();
    // It is the document itself, not a summary of it, and in the order the file wrote it.
    expect(viewer?.textContent).toContain('$schema');
    expect(viewer?.textContent).toContain('required');
  });

  test('the JSON schema toggle is the footer of its table frame, not a line under it', () => {
    const { container } = render(SchemaView, { readonly: true, schema: refundSchema });
    const frame = container.querySelector('.cinder-schema-view__frame');
    expect(frame?.querySelector(':scope > .cinder-schema-view__raw')).not.toBeNull();
    expect(container.querySelector('.cinder-schema-view > .cinder-schema-view__raw')).toBeNull();
  });

  test('the raw schema keeps the file order although the rows put required fields first', async () => {
    const before = Object.keys(workflowSchema.properties);
    const { container } = render(SchemaView, { readonly: true, schema: workflowSchema });
    // Reading the schema for the grid never reorders the document the viewer shows.
    expect(Object.keys(workflowSchema.properties)).toEqual(before);
    expect(before.indexOf('title')).toBeLessThan(before.indexOf('steps'));
    await fireEvent.click(container.querySelector('summary')!);
    const keys = Array.from(container.querySelectorAll('.cinder-json-viewer__key')).map(
      (key) => key.textContent,
    );
    const topLevel = ['$schema:', 'type:', 'required:', 'properties:'];
    expect(keys.filter((key) => topLevel.includes(key ?? ''))).toEqual(topLevel);
  });

  test('a required field draws the marker every form label draws, never a red dot', async () => {
    const { container, getByRole } = render(SchemaView, {
      readonly: true,
      schema: longValuesSchema,
    });
    const required = getByRole('img', { name: 'Required' });
    expect(required.querySelector('.cinder-_required-marker')).not.toBeNull();
    expect(
      container.querySelector('.cinder-schema-view__legend .cinder-_required-marker'),
    ).not.toBeNull();
    const css = await Bun.file(new URL('./schema-view.css', import.meta.url)).text();
    expect(css).not.toContain('status-danger');
  });

  test('a schema with no fields shows an empty state and still offers the raw document', () => {
    const { container, getByText, queryByRole } = render(SchemaView, {
      readonly: true,
      schema: {},
    });
    expect(
      getByText('This schema takes no fields, so there is nothing to fill in.').closest(
        '.cinder-empty-state',
      ),
    ).not.toBeNull();
    expect(queryByRole('table')).toBeNull();
    expect(container.querySelector('[role="row"]')).toBeNull();
    expect(container.querySelector('summary')?.textContent?.trim()).toBe('JSON schema');
  });

  test('a custom empty label replaces the default', () => {
    const { getByText } = render(SchemaView, {
      readonly: true,
      schema: null,
      emptyLabel: 'No input.',
    });
    expect(getByText('No input.')).not.toBeNull();
  });

  test('says when nested fields are cut at maxDepth', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: {
        properties: {
          outer: { properties: { inner: { properties: { deep: { type: 'string' } } } } },
        },
      },
      maxDepth: 1,
    });
    expect(container.textContent).toContain('Nested fields are not shown here.');
    expect(container.textContent).not.toContain('Deep');
  });

  test('forwards attributes and merges the class onto the root', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: refundSchema,
      class: 'custom',
      'data-testid': 'schema',
    } as Parameters<typeof render>[1]);
    const root = container.querySelector('.cinder-schema-view');
    expect(root?.classList.contains('custom')).toBe(true);
    expect(root?.getAttribute('data-testid')).toBe('schema');
  });
});

describe('SchemaView with layout="rows"', () => {
  test('draws each field as an unframed row: its name, the word Required, its type in words, and its rule below', () => {
    const { container, queryByRole } = render(SchemaView, {
      readonly: true,
      schema: {
        type: 'object',
        required: ['assetId'],
        properties: { assetId: { type: 'string', minLength: 1 }, note: { type: 'string' } },
      },
      label: 'Inputs',
      layout: 'rows',
    });

    // No table, no header row and no frame: one list of rows.
    expect(queryByRole('table')).toBeNull();
    expect(container.querySelector('.cinder-schema-view__frame')).toBeNull();
    const items = Array.from(container.querySelectorAll('.cinder-schema-view__item'));
    expect(items).toHaveLength(2);
    const first = requiredInstance(items[0], HTMLElement);
    expect(first.querySelector('.cinder-schema-view__label')?.textContent).toBe('Asset ID');
    expect(first.querySelector('.cinder-schema-view__required-word')?.textContent).toBe('Required');
    // The type is plain words, not the coloured mark, and there is no unexplained dot.
    expect(first.querySelector('.cinder-schema-view__kind-word')?.textContent).toBe('text');
    expect(first.querySelector('.cinder-schema-view__type')).toBeNull();
    expect(first.querySelector('.cinder-schema-view__required')).toBeNull();
    expect(first.querySelector('.cinder-schema-view__item-about')?.textContent).toContain(
      'At least 1 character',
    );
    // A top-level field does not indent; the optional one starts the second group.
    expect(first.getAttribute('data-cinder-depth')).toBe('0');
    expect(items[1]?.hasAttribute('data-cinder-group-start')).toBe(true);
    expect(items[1]?.querySelector('.cinder-schema-view__required-word')).toBeNull();
  });

  test('keeps nested fields folding under their parent', async () => {
    const { container, getByRole } = render(SchemaView, {
      readonly: true,
      schema: refundSchema,
      label: 'Refund input',
      layout: 'rows',
    });
    const labels = () =>
      Array.from(
        container.querySelectorAll('.cinder-schema-view__item .cinder-schema-view__label'),
      ).map((label) => label.textContent);
    expect(labels()).toEqual(['Order ID', 'Customer', 'Email', 'Loyalty tier', 'Refund amount']);
    await fireEvent.click(getByRole('button', { name: 'Hide the fields of Customer' }));
    expect(labels()).toEqual(['Order ID', 'Customer', 'Refund amount']);
  });
});

describe('SchemaView raw placement', () => {
  test('raw="beside" shows the document open in a JSON code block, with no disclosure', () => {
    const { container, getByText } = render(SchemaView, {
      readonly: true,
      schema: searchToolSchema,
      label: 'Inputs',
      layout: 'rows',
      raw: 'beside',
    });

    expect(container.querySelector('.cinder-schema-view__raw')).toBeNull();
    expect(getByText('JSON schema').classList.contains('cinder-schema-view__source-title')).toBe(
      true,
    );
    const code = container.querySelector('.cinder-schema-view__source .cinder-code-block');
    expect(code?.textContent).toContain('"searchText"');
    // The fields and the document are the two halves of one split.
    const split = requiredInstance(
      container.querySelector('.cinder-schema-view__split'),
      HTMLElement,
    );
    expect(split.children[0]?.classList.contains('cinder-schema-view__fields')).toBe(true);
    expect(split.children[1]?.classList.contains('cinder-schema-view__source')).toBe(true);
  });

  test('puts the halves side by side from 38rem of the view’s own width, stacked below it', async () => {
    const css = await Bun.file(new URL('./schema-view.css', import.meta.url)).text();
    expect(css).toMatch(
      /@container \(min-inline-size: 38rem\) \{\s*\.cinder-schema-view__split \{\s*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/,
    );
  });

  test('raw="none" leaves the document out', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: searchToolSchema,
      raw: 'none',
    });
    expect(container.querySelector('.cinder-schema-view__raw')).toBeNull();
    expect(container.querySelector('.cinder-schema-view__source')).toBeNull();
  });
});

describe('SchemaView on a tool page', () => {
  test('readonly rendering has no editing controls or mutation callbacks', () => {
    let changes = 0;
    const { container } = render(SchemaView, {
      id: 'readonly-schema',
      readonly: true,
      schema: { type: 'object', properties: { name: { type: 'string' } } },
      onSchemaChange: () => changes++,
      onValidate: () => changes++,
    });
    expect(container.querySelector('input, textarea, select, [role="tab"]')).toBeNull();
    expect(changes).toBe(0);
  });

  test('readonly rendering projects a JSON string as a schema', () => {
    const { getByText } = render(SchemaView, {
      id: 'readonly-json',
      readonly: true,
      schema: '{"type":"object","properties":{"city":{"type":"string"}}}',
    });
    expect(getByText('city')).not.toBeNull();
  });
  test('the tool input is the shared grid: a required Search text and an optional Limit', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: searchToolSchema,
      label: 'Inputs',
    });
    expect(readRows(container)).toEqual([
      {
        label: 'Search text',
        type: 'text',
        required: true,
        description: 'Matches against agent names and descriptions.',
        depth: '0',
        startsOptional: false,
      },
      {
        label: 'Limit',
        type: 'number',
        required: false,
        description: 'How many agents to return. Defaults to 10.',
        depth: '0',
        startsOptional: true,
      },
    ]);
  });
});

describe('SchemaView required marker flow', () => {
  test('the asterisk sits inside the label, so a wrapped name keeps it after the last word', () => {
    const { container } = render(SchemaView, {
      readonly: true,
      schema: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, other: { type: 'string' } },
      },
    });
    const labels = [...container.querySelectorAll('.cinder-schema-view__label')];
    const required = labels.filter((label) => label.querySelector('.cinder-schema-view__required'));
    expect(required).toHaveLength(1);
    expect(
      container.querySelectorAll('.cinder-schema-view__field > .cinder-schema-view__required'),
    ).toHaveLength(0);
  });
});
