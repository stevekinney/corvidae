import { describe, expect, test } from 'bun:test';

import { toMountProps } from './component-page-live-preview.ts';
import { buildPlaygroundModel, buildSnippet } from './component-page-playground.ts';
import { previewContentFor } from './component-page-preview-content.ts';
import { previewRecipeFor } from './component-page-preview-recipes.ts';
import type { ComponentManifest, PropManifest } from './types.ts';

function manifest(props: PropManifest[]): ComponentManifest {
  return { name: 'Demo', kebabName: 'demo', file: 'demo.svelte', importPath: 'demo', props };
}

function compoundManifest(props: PropManifest[]): ComponentManifest {
  return { ...manifest(props), isCompound: true };
}

test.each(['audio-player', 'video-player', 'video-thumbnail'])(
  'the %s preview points to bundled media',
  async (kebabName) => {
    const component = manifest([
      { name: 'src', control: { kind: 'text' }, bindable: false, optional: false },
    ]);
    const model = buildPlaygroundModel({ ...component, kebabName });
    const source = model.controls.find((control) => control.name === 'src')?.value;
    if (typeof source !== 'string') throw new Error('Expected a source URL');
    expect(source).toStartWith('/media/');
    expect(await Bun.file(new URL(`./assets${source}`, import.meta.url)).exists()).toBe(true);
  },
);

describe('buildPlaygroundModel', () => {
  test('seeds the MarkdownField preview with an accessible label', () => {
    const model = buildPlaygroundModel({
      ...manifest([{ name: 'label', control: { kind: 'text' }, bindable: false, optional: true }]),
      name: 'MarkdownField',
      kebabName: 'markdown-field',
    });
    expect(model.controls).toContainEqual(
      expect.objectContaining({ name: 'label', value: 'Notes' }),
    );
    expect(toMountProps(model.controls, {})).toMatchObject({ label: 'Notes' });
  });
  test('a choice whose documented default is not one of its options starts unset', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'underline',
          control: { kind: 'select', options: ['always', 'hover'] },
          bindable: false,
          optional: true,
          defaultValue: '"always" ("hover" for `more`)',
        },
      ]),
    );
    expect(model.controls).toEqual([
      expect.objectContaining({ name: 'underline', value: '', hasDefault: false, required: false }),
    ]);
    expect(toMountProps(model.controls, {})).toEqual({});
  });

  test('classifies boolean/select/text/number props into controls', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'flag',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
          defaultValue: true,
        },
        {
          name: 'variant',
          control: { kind: 'select', options: ['a', 'b'] },
          bindable: false,
          optional: true,
          defaultValue: 'b',
        },
        {
          name: 'title',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
          defaultValue: 'hi',
        },
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: true,
          defaultValue: 3,
        },
      ]),
    );
    expect(model.controls).toEqual([
      { name: 'flag', hasDefault: true, required: false, kind: 'boolean', value: true },
      {
        name: 'variant',
        hasDefault: true,
        required: false,
        kind: 'select',
        options: ['a', 'b'],
        value: 'b',
      },
      { name: 'title', hasDefault: true, required: false, kind: 'text', value: 'hi' },
      { name: 'count', hasDefault: true, required: false, kind: 'number', value: 3 },
    ]);
    expect(model.skipped).toEqual([]);
    expect(model.hasUnsatisfiedRequired).toBe(false);
    expect(model.unsatisfiedRequired).toEqual([]);
    expect(model.requiresExamplePlayground).toBe(false);
  });

  test('names every required prop it could not synthesize', () => {
    // The page has to tell the reader WHY a generated snippet is missing, so the
    // model reports the blocking prop NAMES, not just that there were some. A
    // bare boolean left the page with nothing honest to say, and it printed
    // "This component has no adjustable props" — false here, since `label` is
    // adjustable and present.
    const model = buildPlaygroundModel(
      manifest([
        { name: 'label', control: { kind: 'text' }, bindable: false, optional: true },
        {
          name: 'items',
          control: { kind: 'unknown', rawType: 'Item[]' },
          bindable: false,
          optional: false,
        },
        {
          name: 'row',
          control: { kind: 'snippet' },
          bindable: false,
          optional: false,
        },
        // Optional and defaulted props never block, however exotic their type.
        {
          name: 'formatter',
          control: { kind: 'unknown', rawType: '(value: number) => string' },
          bindable: false,
          optional: true,
        },
      ]),
    );
    expect(model.unsatisfiedRequired).toEqual(['items', 'row']);
    expect(model.hasUnsatisfiedRequired).toBe(true);
    expect(model.controls.map((control) => control.name)).toEqual(['label']);
  });

  test('skips snippet/unknown props and lists them', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'flag',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
          defaultValue: false,
        },
        { name: 'body', control: { kind: 'snippet' }, bindable: false, optional: true },
        {
          name: 'raw',
          control: { kind: 'unknown', rawType: 'Foo' },
          bindable: false,
          optional: true,
        },
      ]),
    );
    expect(model.controls.map((control) => control.name)).toEqual(['flag']);
    expect(model.skipped).toEqual(['body', 'raw']);
  });

  test('a required snippet (e.g. children) does NOT suppress the playground', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'multiple',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
          defaultValue: false,
        },
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    );
    expect(model.hasUnsatisfiedRequired).toBe(false);
    // Plain `children` get an editable text control rather than a "not adjustable" note.
    expect(model.controls.map((control) => control.name)).toEqual(['multiple', 'children']);
    expect(model.skipped).toEqual([]);
  });

  test('the children control starts with the text written for the component, or with nothing', () => {
    const children: PropManifest = {
      name: 'children',
      control: { kind: 'snippet' },
      bindable: false,
      optional: false,
    };
    const startsWith = (kebabName: string) =>
      buildPlaygroundModel({ ...manifest([children]), kebabName }).controls.find(
        (control) => control.kind === 'text' && control.isChildren === true,
      )?.value;
    expect(startsWith('demo')).toBe('');
    expect(startsWith('button')).toBe(previewContentFor('button')?.children);
  });

  test('a compound component does NOT synthesize a text children control', () => {
    // Accordion-shaped: a `multiple` boolean plus a required structured-children
    // snippet. The compound flag means `children` are `<Accordion.Item>` elements,
    // not plain text, so seeding the display name would render a broken preview.
    const model = buildPlaygroundModel(
      compoundManifest([
        {
          name: 'multiple',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
          defaultValue: false,
        },
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    );
    // `children` is skipped (shown as "not adjustable here"), never synthesized,
    // and the remaining `multiple` control keeps the playground visible.
    expect(model.controls.map((control) => control.name)).toEqual(['multiple']);
    expect(model.skipped).toEqual(['children']);
    expect(model.controls.find((control) => control.name === 'children')).toBeUndefined();
    expect(model.hasUnsatisfiedRequired).toBe(false);
  });

  test('a compound component whose only prop is children yields no controls', () => {
    // With children skipped and nothing else adjustable, the playground model is
    // empty so the page suppresses the generated Playground section entirely and
    // leans on the Examples/Overview previews for real usage.
    const model = buildPlaygroundModel(
      compoundManifest([
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    );
    expect(model.controls).toEqual([]);
    expect(model.skipped).toEqual(['children']);
  });

  test('uses a contract-valid BarChart preview seed instead of disconnected generic values', () => {
    const model = buildPlaygroundModel({
      ...manifest([
        {
          name: 'data',
          control: {
            kind: 'array',
            rawType: 'BarChartDatum[]',
            element: { fields: [], degenerate: true },
          },
          bindable: false,
          optional: false,
        },
        { name: 'categoryKey', control: { kind: 'text' }, bindable: false, optional: false },
        {
          name: 'series',
          control: {
            kind: 'array',
            rawType: 'BarChartSeries[]',
            element: { fields: [], degenerate: true },
          },
          bindable: false,
          optional: false,
        },
      ]),
      name: 'Bar chart',
      kebabName: 'bar-chart',
    });

    expect(model.controls).toContainEqual(
      expect.objectContaining({ name: 'categoryKey', value: 'month' }),
    );
    expect(model.seeds.map(({ name, value }) => ({ name, value }))).toEqual([
      {
        name: 'data',
        value: [
          { month: 'January', revenue: 42 },
          { month: 'February', revenue: 58 },
          { month: 'March', revenue: 73 },
        ],
      },
      {
        name: 'series',
        value: [{ id: 'revenue', label: 'Revenue', valueKey: 'revenue' }],
      },
    ]);
  });

  test('uses stable DataTable row identities in its explicit preview seed', () => {
    const model = buildPlaygroundModel({
      ...manifest([
        {
          name: 'columns',
          control: {
            kind: 'array',
            rawType: 'DataTableColumn[]',
            element: { fields: [], degenerate: true },
          },
          bindable: false,
          optional: false,
        },
        {
          name: 'rows',
          control: {
            kind: 'array',
            rawType: 'DataTableRow[]',
            element: { fields: [], degenerate: true },
          },
          bindable: false,
          optional: false,
        },
      ]),
      name: 'Data table',
      kebabName: 'data-table',
    });

    expect(model.seeds.map(({ name, value }) => ({ name, value }))).toEqual([
      {
        name: 'columns',
        value: [
          { key: 'name', label: 'Name', rowHeader: true },
          { key: 'role', label: 'Role' },
        ],
      },
      {
        name: 'rows',
        value: [
          { id: 'ada', name: 'Ada Lovelace', role: 'Engineer' },
          { id: 'grace', name: 'Grace Hopper', role: 'Admiral' },
        ],
      },
    ]);
  });

  test('uses complete shortcut entries in the KeyboardShortcuts preview seed', () => {
    const model = buildPlaygroundModel({
      ...manifest([
        {
          name: 'groups',
          control: {
            kind: 'array',
            rawType: 'KeyboardShortcutGroup[]',
            element: { fields: [], degenerate: true },
          },
          bindable: false,
          optional: false,
        },
      ]),
      name: 'Keyboard shortcuts',
      kebabName: 'keyboard-shortcuts',
    });

    expect(model.seeds.map(({ name, value }) => ({ name, value }))).toEqual([
      {
        name: 'groups',
        value: [
          {
            label: 'General',
            shortcuts: [{ action: 'Open command palette', keys: ['Meta', 'K'] }],
          },
        ],
      },
    ]);
  });

  test('a non-children snippet prop stays non-adjustable (skipped)', () => {
    const model = buildPlaygroundModel(
      manifest([{ name: 'header', control: { kind: 'snippet' }, bindable: false, optional: true }]),
    );
    expect(model.controls).toEqual([]);
    expect(model.skipped).toEqual(['header']);
  });

  test('a required non-children snippet prop suppresses the generated preview', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'open',
          control: { kind: 'boolean' },
          bindable: true,
          optional: true,
          defaultValue: false,
        },
        { name: 'items', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    );
    expect(model.hasUnsatisfiedRequired).toBe(true);
    expect(model.skipped).toEqual(['items']);
  });

  test('a required non-snippet prop with no default suppresses the generated preview', () => {
    const model = buildPlaygroundModel(
      manifest([
        {
          name: 'variant',
          control: { kind: 'select', options: ['x'] },
          bindable: false,
          optional: true,
          defaultValue: 'x',
        },
        {
          name: 'value',
          control: { kind: 'unknown', rawType: 'T' },
          bindable: false,
          optional: false,
        },
      ]),
    );
    expect(model.hasUnsatisfiedRequired).toBe(true);
    expect(model.skipped).toContain('value');
  });

  test.each([
    ['Autocomplete', 'autocomplete', '@lostgradient/cinder'],
    ['Spectrogram', 'spectrogram', '@lostgradient/cinder'],
    ['Backdrop', 'backdrop', '@lostgradient/cinder'],
    ['Alert dialog', 'alert-dialog', '@lostgradient/cinder'],
    ['Confirm dialog', 'confirm-dialog', '@lostgradient/cinder'],
    ['Command menu', 'command-menu', '@lostgradient/cinder'],
    ['Button group', 'button-group', '@lostgradient/cinder'],
    ['Checkbox group', 'checkbox-group', '@lostgradient/cinder'],
    ['Form field', 'form-field', '@lostgradient/cinder'],
    ['Form section', 'form-section', '@lostgradient/cinder'],
    ['Scroll area', 'scroll-area', '@lostgradient/cinder'],
    ['Segmented control', 'segmented-control', '@lostgradient/cinder'],
    ['Side navigation', 'side-navigation', '@lostgradient/cinder'],
    ['Sidebar', 'sidebar', '@lostgradient/cinder'],
  ] as const)(
    'marks %s as example-only when authored examples are required',
    (name, kebabName, importPath) => {
      const model = buildPlaygroundModel({
        name,
        kebabName,
        file: `${kebabName}.svelte`,
        importPath,
        props: [
          { name: 'value', control: { kind: 'text' }, bindable: true, optional: true },
          {
            name: 'dataSource',
            control: { kind: 'unknown', rawType: `${name}DataSource` },
            bindable: false,
            optional: true,
          },
        ],
      });
      expect(model.controls.map((control) => control.name)).toEqual(['value']);
      expect(model.requiresExamplePlayground).toBe(true);
    },
  );

  test('an optional choice with no default stays unset, and out of the code', () => {
    const choice = (name: string, extra: Partial<PropManifest> = {}): PropManifest => ({
      name,
      control: { kind: 'select', options: ['icon', 'large'] },
      bindable: false,
      optional: true,
      ...extra,
    });
    const { controls } = buildPlaygroundModel(
      manifest([
        choice('size'),
        choice('fit', { defaultValue: 'large' }),
        choice('kind', { optional: false }),
      ]),
    );
    expect(controls.map(({ value }) => value)).toEqual(['', 'large', 'icon']);
    expect(buildSnippet('Demo', controls, {})).toBe('<Demo kind="icon" />');
  });

  test('a required value nobody wrote is reported, never invented', () => {
    const model = buildPlaygroundModel(
      manifest([
        { name: 'id', control: { kind: 'text' }, bindable: false, optional: false },
        { name: 'label', control: { kind: 'text' }, bindable: false, optional: false },
        { name: 'count', control: { kind: 'number' }, bindable: false, optional: false },
        {
          name: 'items',
          control: { kind: 'array', rawType: 'string[]', element: { kind: 'string' } },
          bindable: false,
          optional: false,
        },
      ]),
    );
    // Nobody reads an id, so that one is derived.
    expect(model.unsatisfiedRequired).toEqual(['label', 'count', 'items']);
    expect(model.controls.map(({ value }) => value)).toEqual(['demo-example', '', 0]);
    expect(model.seeds).toEqual([]);
  });
});

// A bare mount of these draws nothing, which left the Playground stage a blank box.
describe('components a bare mount cannot show', () => {
  test.each(['inline-confirm', 'modal-region', 'selection-popover', 'table-of-contents'])(
    '%s uses its authored example',
    (kebabName) => {
      const model = buildPlaygroundModel({ ...manifest([]), kebabName });
      expect(model.requiresExamplePlayground).toBe(true);
    },
  );
});

describe('display feedback live stages', () => {
  test('the AppBar stage uses its interactive authored example', () => {
    expect(
      buildPlaygroundModel({ ...manifest([]), kebabName: 'app-bar' }).requiresExamplePlayground,
    ).toBe(true);
  });

  test('the live mount receives the written CodeBlock, DonutChart, CodeLocation and Knob values', () => {
    const propsFor = (kebabName: string, props: PropManifest[]) => {
      const model = buildPlaygroundModel({ ...manifest(props), kebabName });
      const recipe = previewRecipeFor(kebabName);
      const values = Object.fromEntries(
        model.controls.map((control) => {
          const written = recipe?.props?.[control.name];
          return [
            control.name,
            typeof written === 'string' ||
            typeof written === 'number' ||
            typeof written === 'boolean'
              ? written
              : control.value,
          ];
        }),
      );
      return toMountProps(model.controls, values, model.seeds, recipe);
    };
    const prop = (name: string, kind: 'boolean' | 'number' | 'text'): PropManifest => ({
      name,
      control: { kind },
      bindable: false,
      optional: true,
    });
    const code = propsFor('code-block', [
      { ...prop('copyable', 'boolean'), defaultValue: false },
      prop('copyFloating', 'boolean'),
      prop('language', 'text'),
    ]);
    expect(code).toMatchObject({
      copyable: true,
      copyFloating: true,
      language: 'typescript',
      wrap: true,
    });
    expect(propsFor('donut-chart', [prop('centerLabel', 'text')])).toMatchObject({
      centerLabel: 'Total',
    });
    expect(
      propsFor('code-location', [prop('line', 'number'), prop('lineEnd', 'number')]),
    ).toMatchObject({ line: 3, lineEnd: 8 });
    expect(propsFor('knob', [prop('value', 'number')])).toMatchObject({ value: 43 });
    expect(propsFor('message', [prop('nameVisible', 'boolean')])).toMatchObject({
      role: 'assistant',
      nameVisible: false,
    });
  });
});

describe('image seeds', () => {
  test('image-compare is seeded with images that load, not placeholder words', () => {
    const imageProp = (name: string) => ({
      name,
      control: {
        kind: 'object' as const,
        rawType: 'ImageCompareImage',
        shape: { fields: [{ name: 'src', shape: { kind: 'string' as const } }], degenerate: false },
      },
      bindable: false,
      optional: false,
    });
    const model = buildPlaygroundModel({
      ...manifest([imageProp('before'), imageProp('after')]),
      kebabName: 'image-compare',
    });
    expect(model.hasUnsatisfiedRequired).toBe(false);
    for (const seed of model.seeds) {
      expect((seed.value as { src: string }).src).toStartWith('data:image/svg+xml,');
    }
    expect(model.seeds.map((seed) => seed.name)).toEqual(['before', 'after']);
  });
});

describe('structural seeds', () => {
  const list = (name: string, extra: Partial<PropManifest> = {}): PropManifest => ({
    name,
    control: { kind: 'array', rawType: 'string[]', element: { kind: 'string' } },
    bindable: false,
    optional: false,
    ...extra,
  });

  test('leaves an optional or defaulted list alone when nothing was written for it', () => {
    // Supplying a value the component did not ask for overwrites its own: `PhoneInput.countries`
    // once had its full list replaced by three invented ones.
    const model = buildPlaygroundModel(
      manifest([
        list('optionalItems', { optional: true }),
        list('defaultedItems', { defaultValue: [] }),
      ]),
    );
    expect(model.seeds).toEqual([]);
    expect(model.skipped).toEqual(['optionalItems', 'defaultedItems']);
    expect(model.hasUnsatisfiedRequired).toBe(false);
  });

  test('prints written values as Svelte source, inline when short and as a preamble when long', () => {
    const short = buildPlaygroundModel({ ...manifest([list('keys')]), kebabName: 'shortcut-hint' });
    expect(buildSnippet('Widget', short.controls, {}, short.seeds)).toContain("keys={['");

    const long = buildPlaygroundModel({
      ...manifest([list('options', { optional: true })]),
      kebabName: 'select',
    });
    const snippet = buildSnippet('Widget', long.controls, {}, long.seeds, 'pkg/widget');
    expect(snippet).toContain("import { Widget } from 'pkg/widget';");
    // Annotated, so TypeScript keeps a literal like `tone: 'info'` instead of widening it to string.
    expect(snippet).toContain("import type { ComponentProps } from 'svelte';");
    expect(snippet).toContain(
      "const options: ComponentProps<typeof Widget>['options'] = [{ value: ",
    );
    expect(snippet).toContain('<Widget {options} />');
  });
});

describe('buildSnippet', () => {
  const controls = buildPlaygroundModel(
    manifest([
      {
        name: 'multiple',
        control: { kind: 'boolean' },
        bindable: false,
        optional: true,
        defaultValue: false,
      },
      {
        name: 'size',
        control: { kind: 'select', options: ['sm', 'md'] },
        bindable: false,
        optional: true,
        defaultValue: 'md',
      },
    ]),
  ).controls;

  test('omits a false boolean and renders self-closing when no attributes', () => {
    // `size` stays at its 'md' default (a select is never empty at runtime), so
    // it is omitted; `multiple` is at its `false` default, so it is too.
    expect(buildSnippet('Accordion', controls, { multiple: false, size: 'md' })).toBe(
      '<Accordion />',
    );
  });

  test('renders a true boolean as a bare attribute', () => {
    expect(buildSnippet('Accordion', controls, { multiple: true, size: 'md' })).toBe(
      '<Accordion multiple />',
    );
  });

  test('omits a cleared recipe control rather than restoring its baseline', () => {
    const labelControl = buildPlaygroundModel(
      manifest([
        {
          name: 'ariaLabel',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
        },
      ]),
    ).controls;

    expect(
      buildSnippet('Progress', labelControl, { ariaLabel: '' }, [], undefined, {
        ariaLabel: 'Loading progress',
      }),
    ).toBe('<Progress />');
    expect(
      buildSnippet('Progress', labelControl, { ariaLabel: 'Upload progress' }, [], undefined, {
        ariaLabel: 'Loading progress',
      }),
    ).toBe('<Progress ariaLabel="Upload progress" />');
  });

  test('keeps recipe children in the generated snippet when no text control exists', () => {
    expect(
      buildSnippet(
        'Marquee',
        [],
        {},
        [],
        undefined,
        { label: 'Announcements' },
        '{#snippet children()}Announcement{/snippet}',
      ),
    ).toBe('<Marquee label="Announcements">{#snippet children()}Announcement{/snippet}</Marquee>');
  });

  test.each([
    ['floating-action', 'FloatingAction', "import Plus from '@lucide/svelte/icons/plus';"],
    ['tooltip', 'Tooltip', "import { Button } from '@lostgradient/cinder';"],
  ])(
    'imports the components inside the %s recipe children',
    (recipeName, exportName, statement) => {
      const recipe = previewRecipeFor(recipeName);
      const snippet = buildSnippet(
        exportName,
        [],
        {},
        [],
        'pkg/widget',
        recipe?.props,
        recipe?.snippetChildren,
        recipe?.snippetImports,
      );
      expect(snippet).toContain(statement);
      expect(snippet).toContain(`import { ${exportName} } from 'pkg/widget';`);
    },
  );

  test('every recipe imports each component its children use', () => {
    const cwd = new URL('../../../components', import.meta.url).pathname;
    const names = [...new Bun.Glob('*/src/components/*/*.meta.json').scanSync({ cwd })].map(
      (file) => file.split('/').at(-2)!,
    );
    const checked: string[] = [];
    for (const name of names) {
      const recipe = previewRecipeFor(name);
      for (const [, component] of recipe?.snippetChildren?.matchAll(/<([A-Z]\w*)/g) ?? []) {
        checked.push(name);
        expect(recipe?.snippetImports?.join('\n') ?? '', name).toMatch(
          new RegExp(`\\b${component}\\b`),
        );
      }
    }
    expect(checked).toContain('tooltip');
  });

  test('preserves Marquee separator semantics in the generated snippet', () => {
    const recipe = previewRecipeFor('marquee');
    const snippet = buildSnippet(
      'Marquee',
      [],
      {},
      [],
      undefined,
      recipe?.props,
      recipe?.snippetChildren,
    );

    expect(snippet.match(/aria-hidden="true"/g)).toHaveLength(2);
  });

  test.each([
    ['masonry', 'Masonry', 'Item 1'],
    ['aspect-ratio', 'AspectRatio', 'Aspect-ratio content'],
    ['surface', 'Surface', 'This Surface, at the selected tone'],
  ])('copies the %s recipe children with its preview', (recipeName, exportName, content) => {
    const recipe = previewRecipeFor(recipeName);
    expect(recipe?.snippetChildren).toBeDefined();
    expect(
      buildSnippet(exportName, [], {}, [], undefined, recipe?.props, recipe?.snippetChildren),
    ).toContain(content);
  });

  test('renders string attributes and stacks multiple onto separate lines', () => {
    expect(buildSnippet('Accordion', controls, { multiple: true, size: 'sm' })).toBe(
      '<Accordion\n  multiple\n  size="sm"\n/>',
    );
  });

  test('renders a number control as an unquoted expression attribute', () => {
    const numberControls = buildPlaygroundModel(
      manifest([
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: true,
          defaultValue: 0,
        },
      ]),
    ).controls;
    expect(buildSnippet('Comp', numberControls, { count: 42 })).toBe('<Comp count={42} />');
  });

  test('escapes a string value with attribute-breaking characters as an expression', () => {
    const textControls = buildPlaygroundModel(
      manifest([
        {
          name: 'label',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
          defaultValue: '',
        },
      ]),
    ).controls;
    // A double-quote, ampersand, or angle bracket in a `name="..."` attribute
    // would produce invalid Svelte that won't copy-paste; fall back to a
    // JSON-escaped expression.
    expect(buildSnippet('Comp', textControls, { label: 'a "b" & <c>' })).toBe(
      '<Comp label={"a \\"b\\" & <c>"} />',
    );
    // A safe value keeps the plain quoted-attribute form.
    expect(buildSnippet('Comp', textControls, { label: 'plain' })).toBe('<Comp label="plain" />');
  });

  test('omits a control at its default value from the snippet', () => {
    // A select at its default value ('left') should produce a self-closing tag.
    const selectControls = buildPlaygroundModel(
      manifest([
        {
          name: 'align',
          control: { kind: 'select', options: ['left', 'center', 'right'] },
          bindable: false,
          optional: true,
          defaultValue: 'left',
        },
      ]),
    ).controls;
    expect(buildSnippet('Table', selectControls, { align: 'left' })).toBe('<Table />');
  });

  test('emits only controls that have changed from their default', () => {
    const mixedControls = buildPlaygroundModel(
      manifest([
        {
          name: 'align',
          control: { kind: 'select', options: ['left', 'center', 'right'] },
          bindable: false,
          optional: true,
          defaultValue: 'left',
        },
        {
          name: 'as',
          control: { kind: 'select', options: ['td', 'th'] },
          bindable: false,
          optional: true,
          defaultValue: 'td',
        },
      ]),
    ).controls;
    // Only 'align' changed; 'as' is still at its default 'td'.
    expect(buildSnippet('Table', mixedControls, { align: 'center', as: 'td' })).toBe(
      '<Table align="center" />',
    );
  });

  test('emits name="" when a text prop with a non-empty default is cleared', () => {
    // Regression: clearing a non-empty default to '' is a real state change, so
    // the snippet must preserve `label=""`. Omitting it would silently revert to
    // the default ('Submit') when pasted, contradicting the live UI.
    const withDefault = buildPlaygroundModel(
      manifest([
        {
          name: 'label',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
          defaultValue: 'Submit',
        },
      ]),
    ).controls;
    // Cleared to '' (differs from the 'Submit' default) → emitted as label="".
    expect(buildSnippet('Comp', withDefault, { label: '' })).toBe('<Comp label="" />');
    // Still at the default → omitted.
    expect(buildSnippet('Comp', withDefault, { label: 'Submit' })).toBe('<Comp />');
  });

  test('omits an empty string when the prop has no default or an empty default', () => {
    // No manifest default: the seeded '' is noise — `name=""` adds nothing.
    const noDefault = buildPlaygroundModel(
      manifest([{ name: 'label', control: { kind: 'text' }, bindable: false, optional: true }]),
    ).controls;
    expect(buildSnippet('Comp', noDefault, { label: '' })).toBe('<Comp />');

    // Explicit empty-string default: '' equals the default → still omitted.
    const emptyDefault = buildPlaygroundModel(
      manifest([
        {
          name: 'label',
          control: { kind: 'text' },
          bindable: false,
          optional: true,
          defaultValue: '',
        },
      ]),
    ).controls;
    expect(buildSnippet('Comp', emptyDefault, { label: '' })).toBe('<Comp />');
  });

  test('omits a number control at its default 0, emits it when changed', () => {
    const numberControls = buildPlaygroundModel(
      manifest([
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: true,
          defaultValue: 0,
        },
      ]),
    ).controls;
    expect(buildSnippet('Comp', numberControls, { count: 0 })).toBe('<Comp />');
    expect(buildSnippet('Comp', numberControls, { count: 42 })).toBe('<Comp count={42} />');
  });

  test('emits name={false} when a boolean defaulting to true is toggled off', () => {
    // Regression: omitting the prop would render the default `true`, so a snippet
    // that drops a user-selected `false` silently contradicts the live UI.
    const trueByDefault = buildPlaygroundModel(
      manifest([
        {
          name: 'closable',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
          defaultValue: true,
        },
      ]),
    ).controls;
    // At its `true` default → omitted (omitting renders `true`, the same state).
    expect(buildSnippet('Modal', trueByDefault, { closable: true })).toBe('<Modal />');
    // Toggled to `false` → must be explicit, not dropped.
    expect(buildSnippet('Modal', trueByDefault, { closable: false })).toBe(
      '<Modal closable={false} />',
    );
  });

  test('keeps a synthesized seed visible when the prop has no manifest default', () => {
    // Regression: a control without a manifest default seeds a placeholder
    // (first option / `0` / `false`) that is NOT the component's real default,
    // so it must stay in the snippet rather than being elided as if it were one.
    const noDefault = buildPlaygroundModel(
      manifest([
        {
          name: 'variant',
          control: { kind: 'select', options: ['primary', 'secondary'] },
          bindable: false,
          optional: true,
        },
        {
          name: 'disabled',
          control: { kind: 'boolean' },
          bindable: false,
          optional: true,
        },
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: true,
        },
      ]),
    ).controls;
    // The seeded values are surfaced explicitly, because we cannot prove they
    // match the component's own defaults — EXCEPT the empty placeholders `''`
    // and `0`, which the generator invented for props that declared no default
    // at all. Emitting those claims the reader asked for them: `Image` seeded
    // `width={0} height={0}` and collapsed the element to nothing however good
    // its `src` was. `toMountProps` drops the same two, so the live preview and
    // the copyable snippet stay in agreement.
    expect(
      buildSnippet('Widget', noDefault, { variant: 'primary', disabled: false, count: 0 }),
    ).toBe('<Widget\n  variant="primary"\n  disabled={false}\n/>');
  });

  test('keeps a zero the component requires but drops one it never asked for', () => {
    // Regression: `0` was dropped from the snippet for every number control without a
    // manifest default, so a REQUIRED number prop (`QuotaMeter.used`, `Sparkbar.value`,
    // `DiffStatistics.added`) copied as code that omits a value the component cannot
    // do without. Only an optional prop can be omitted.
    const controls = buildPlaygroundModel(
      manifest([
        { name: 'used', control: { kind: 'number' }, bindable: false, optional: false },
        { name: 'width', control: { kind: 'number' }, bindable: false, optional: true },
      ]),
    ).controls;

    expect(buildSnippet('Meter', controls, { used: 0, width: 0 })).toBe('<Meter used={0} />');
  });

  test('keeps a required text value the reader cleared but drops an optional one', () => {
    // Regression: `''` was dropped from the snippet for every text control without a manifest
    // default, so a reader who cleared a REQUIRED text control (`Image.alt`, where `alt=""` is
    // how an image says it is decorative) copied code that omits a prop its type requires. Only
    // an optional prop can be omitted, as with the required zero above.
    const controls = buildPlaygroundModel(
      manifest([
        { name: 'alt', control: { kind: 'text' }, bindable: false, optional: false },
        { name: 'caption', control: { kind: 'text' }, bindable: false, optional: true },
      ]),
    ).controls;

    expect(buildSnippet('Picture', controls, { alt: '', caption: '' })).toBe('<Picture alt="" />');
  });

  test('records that a prop with no default and no valid omission is required', () => {
    const controls = buildPlaygroundModel(
      manifest([
        { name: 'used', control: { kind: 'number' }, bindable: false, optional: false },
        { name: 'width', control: { kind: 'number' }, bindable: false, optional: true },
        {
          name: 'count',
          control: { kind: 'number' },
          bindable: false,
          optional: false,
          defaultValue: 3,
        },
      ]),
    ).controls;

    expect(controls.map((control) => [control.name, control.required === true])).toEqual([
      ['used', true],
      ['width', false],
      ['count', false],
    ]);
  });

  test('renders a children control as element content, not an attribute', () => {
    const withChildren = buildPlaygroundModel(
      manifest([
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    ).controls;
    // Seeded with the component name → open/close pair, not self-closing.
    expect(buildSnippet('Badge', withChildren, { children: 'Badge' })).toBe('<Badge>Badge</Badge>');
    // Edited content flows through.
    expect(buildSnippet('Badge', withChildren, { children: 'Beta' })).toBe('<Badge>Beta</Badge>');
    // Cleared children → minimal self-closing form (no empty open/close pair).
    expect(buildSnippet('Badge', withChildren, { children: '' })).toBe('<Badge />');
  });

  test('escapes children text so the copied snippet stays valid Svelte', () => {
    const withChildren = buildPlaygroundModel(
      manifest([
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    ).controls;
    // `<`, `&`, and `{` are special in Svelte text content; escape them so the
    // pasted snippet renders the literal text the live preview shows.
    expect(buildSnippet('Badge', withChildren, { children: '<strong>x</strong>' })).toBe(
      '<Badge>&lt;strong>x&lt;/strong></Badge>',
    );
    expect(buildSnippet('Badge', withChildren, { children: 'a & b' })).toBe(
      '<Badge>a &amp; b</Badge>',
    );
    expect(buildSnippet('Badge', withChildren, { children: '{count}' })).toBe(
      '<Badge>&lbrace;count}</Badge>',
    );
  });

  test('combines attribute controls with children content', () => {
    const mixed = buildPlaygroundModel(
      manifest([
        {
          name: 'variant',
          control: { kind: 'select', options: ['neutral', 'danger'] },
          bindable: false,
          optional: true,
          defaultValue: 'neutral',
        },
        { name: 'children', control: { kind: 'snippet' }, bindable: false, optional: false },
      ]),
    ).controls;
    // One attribute + children → single-attribute open/close form.
    expect(buildSnippet('Badge', mixed, { variant: 'danger', children: 'Beta' })).toBe(
      '<Badge variant="danger">Beta</Badge>',
    );
    // Attribute at its default is omitted; children still render as content.
    expect(buildSnippet('Badge', mixed, { variant: 'neutral', children: 'Beta' })).toBe(
      '<Badge>Beta</Badge>',
    );
  });
});
