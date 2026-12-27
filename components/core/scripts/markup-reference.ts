// Cinder's static markup reference (COR-3152). A page that is not Svelte (a design canvas, a static
// prototype) links Cinder's stylesheet but cannot mount the components, so it needs the exact markup
// each component renders. This script server-renders chosen documentation examples and writes the
// result to `markup-reference.md`, which the package exports as `@lostgradient/cinder/markup-reference`.
//
//   bun scripts/markup-reference.ts           print the reference
//   bun scripts/markup-reference.ts --write   rewrite markup-reference.md
//   bun scripts/markup-reference.ts --check   exit 1 when markup-reference.md is stale
//
// `scripts/markup-reference.integration.test.ts` runs the same check, so a component whose rendered
// classes drift from the published markup fails a test.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { prepareSvelteServerSources, renderSvelteOnServer } from '@lostgradient/testing';
import * as htmlPlugin from 'prettier/plugins/html';
import { format } from 'prettier/standalone';

/** The components the reference covers, each with the documentation examples that show its markup. */
const markupReferenceComponents: ReadonlyArray<{
  component: string;
  name: string;
  examples: readonly string[];
  /** Examples written here for modifiers no documentation example exercises. */
  additional?: ReadonlyArray<{ id: string; title: string; description: string; code: string }>;
}> = [
  {
    component: 'description-list',
    name: 'DescriptionList',
    examples: ['basic', 'variants'],
    additional: [
      {
        id: 'layout-modifiers',
        title: 'Framed, linked, side-by-side and stacked lists',
        description:
          'The layout flags: `framed` draws a border, a row `href` makes the term a link, `sideBySide` puts term and definition on one line, and `stack` stacks them.',
        code: `<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';

  const items = [{ term: 'Name', definition: 'Cinder' }];
</script>

<DescriptionList {items} framed />
<DescriptionList items={[{ term: 'Repository', definition: 'corvidae', href: '/repository' }]} />
<DescriptionList {items} sideBySide />
<DescriptionList {items} stack />
`,
      },
    ],
  },
  {
    component: 'setting-row',
    name: 'SettingRow',
    examples: ['basic', 'states'],
    additional: [
      {
        id: 'control-align-and-status',
        title: 'Stretched control, saved status and error',
        description:
          '`controlAlign="stretch"` widens the control, `status="saved"` and `status="saved-restart"` set the save status, and `error` sets the error state.',
        code: `<script lang="ts">
  import { SettingRow } from '@lostgradient/cinder';
</script>

<SettingRow id="stretch" label="Name" controlAlign="stretch" status="saved">
  {#snippet control()}<input id="stretch" />{/snippet}
</SettingRow>
<SettingRow id="restart" label="Port" status="saved-restart">
  {#snippet control()}<input id="restart" />{/snippet}
</SettingRow>
<SettingRow id="broken" label="Email" error="Enter an email address.">
  {#snippet control()}<input id="broken" />{/snippet}
</SettingRow>
`,
      },
    ],
  },
  {
    component: 'docked-action-bar',
    name: 'DockedActionBar',
    examples: ['basic', 'decision', 'off'],
  },
  {
    component: 'segmented-control',
    name: 'SegmentedControl',
    examples: ['basic', 'navigation', 'tablist', 'sizing', 'compact-spacing'],
    additional: [
      {
        id: 'layout-modifiers',
        title: 'Vertical, full-width, stacked and detached controls',
        description:
          '`orientation="vertical"`, `fullWidth`, `detached` and `size="lg"` set the layout modifiers.',
        code: `<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="vertical" label="Vertical" orientation="vertical" size="lg">
  <Segment value="a">A</Segment>
  <Segment value="b">B</Segment>
</SegmentedControl>
<SegmentedControl id="wide" label="Full width" fullWidth>
  <Segment value="a">A</Segment>
  <Segment value="b">B</Segment>
</SegmentedControl>
<SegmentedControl id="apart" label="Detached" detached overflow="select">
  <Segment value="a">A</Segment>
  <Segment value="b">B</Segment>
</SegmentedControl>
`,
      },
    ],
  },
  { component: 'form-actions', name: 'FormActions', examples: ['basic', 'sticky', 'save-failed'] },
  { component: 'empty-state', name: 'EmptyState', examples: ['basic', 'with-icon'] },
  { component: 'action-row', name: 'ActionRow', examples: ['basic'] },
  { component: 'card', name: 'Card', examples: ['basic', 'with-header-and-footer', 'edge'] },
  { component: 'button', name: 'Button', examples: ['variants', 'sizes', 'icon-only'] },
  { component: 'badge', name: 'Badge', examples: ['variants', 'sizes'] },
  { component: 'callout', name: 'Callout', examples: ['variants'] },
  { component: 'stacked-list-item', name: 'StackedListItem', examples: ['basic', 'selected-row'] },
  { component: 'edge-to-edge-list', name: 'EdgeToEdgeList', examples: ['basic'] },
  { component: 'code-block', name: 'CodeBlock', examples: ['static-markup'] },
  { component: 'table', name: 'Table', examples: ['static-markup'] },
  { component: 'link', name: 'Link', examples: ['static-markup'] },
  { component: 'pagination', name: 'Pagination', examples: ['static-markup'] },
];

const packageDirectory = resolve(import.meta.dirname, '..');
export const markupReferencePath = resolve(packageDirectory, 'markup-reference.md');

type ExampleEntry = { id: string; title: string; description: string; code: string };

/** Examples render from the generated public artifact. */
const scratchDirectory = resolve(packageDirectory, 'node_modules/.markup-reference');

function examplePath(component: string, id: string): string {
  return resolve(scratchDirectory, `${component}-${id}.svelte`);
}

/**
 * Server-render output carries hydration markers; a static page needs none of them. Whitespace
 * between elements is collapsed for the formatter to reflow, except inside `<pre>`, where it is the
 * content: a highlighted block without line numbers has only line breaks between its lines.
 */
function stripHydrationMarkers(html: string): string {
  return html
    .replaceAll(/<!--[\s\S]*?-->/g, '')
    .replaceAll(/\sdata-cinder-adopt="[^"]*"/g, '')
    .replaceAll(/(<pre\b[\s\S]*?<\/pre>)|>\s+(?=<)/g, (_match, pre?: string) => pre ?? '> ');
}

/** Every class the markup uses, base classes before modifier classes, each once. */
function classesOf(html: string): { base: string[]; modifiers: string[] } {
  const classes = new Set<string>();
  for (const match of html.matchAll(/\sclass="([^"]*)"/g)) {
    // `example-*` classes belong to the documentation page that shows the example, not the component.
    for (const name of match[1]!.split(/\s+/)) {
      if (name !== '' && !name.startsWith('example-')) classes.add(name);
    }
  }
  const isModifier = (name: string): boolean =>
    name.includes('--') || /^[a-z]+-(?:variant|size)-/.test(name);
  const sorted = [...classes].toSorted();
  return { base: sorted.filter((name) => !isModifier(name)), modifiers: sorted.filter(isModifier) };
}

/** The `data-cinder-*` attributes a component sets, as written, each once. A flag has no value. */
function attributesOf(html: string): string[] {
  const attributes = new Set<string>();
  for (const match of html.matchAll(/\s(data-cinder-[a-z-]+)(?:="([^"]*)")?/g)) {
    attributes.add(match[2] ? `${match[1]}="${match[2]}"` : match[1]!);
  }
  return [...attributes].toSorted();
}

async function renderExample(component: string, id: string): Promise<string> {
  const raw = await renderSvelteOnServer(
    examplePath(component, id),
    {},
    { conditions: ['svelte'] },
  );
  const formatted = await format(stripHydrationMarkers(raw), {
    parser: 'html',
    plugins: [htmlPlugin],
    printWidth: 100,
  });
  return formatted.trimEnd();
}

async function exampleEntries(component: string): Promise<Map<string, ExampleEntry>> {
  const path = resolve(packageDirectory, '.metadata', component, 'examples.json');
  const parsed = JSON.parse(await readFile(path, 'utf8')) as { examples: ExampleEntry[] };
  return new Map(parsed.examples.map((entry) => [entry.id, entry]));
}

/** The reference's full text, rendered from the components as they are now. */
export async function renderMarkupReference(): Promise<string> {
  await rm(scratchDirectory, { recursive: true, force: true });
  await mkdir(scratchDirectory, { recursive: true });
  try {
    return await renderAll();
  } finally {
    await rm(scratchDirectory, { recursive: true, force: true });
  }
}

async function renderAll(): Promise<string> {
  const entriesByComponent = new Map<string, Map<string, ExampleEntry>>();
  for (const { component, examples, additional } of markupReferenceComponents) {
    const entries = await exampleEntries(component);
    entriesByComponent.set(component, entries);
    for (const id of examples) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`${component} has no example "${id}"`);
      await writeFile(examplePath(component, id), entry.code);
    }
    for (const entry of additional ?? []) {
      entries.set(entry.id, entry);
      await writeFile(examplePath(component, entry.id), entry.code);
    }
  }
  const paths = markupReferenceComponents.flatMap(({ component, examples, additional }) =>
    [...examples, ...(additional ?? []).map(({ id }) => id)].map((id) =>
      examplePath(component, id),
    ),
  );
  await prepareSvelteServerSources(paths, { conditions: ['svelte'] });

  const sections: string[] = [
    '# Cinder static markup reference',
    [
      "The exact markup Cinder components render, for pages that are not Svelte: a design canvas or a static prototype that links `bundle.css` (or Cinder's component stylesheets) and cannot mount the components.",
      'Copy the elements, classes and `data-cinder-*` attributes below instead of writing a look-alike class and styling it by hand.',
      "Each example is a documentation example server-rendered by the component, with the example's text kept as sample content. Ids such as `s1-display-name` are generated per render: give your own elements unique ids.",
      "This file is generated by `bun scripts/markup-reference.ts --write`, and `scripts/markup-reference.integration.test.ts` fails when a component's rendered classes drift from it.",
    ].join('\n\n'),
  ];

  for (const { component, name, examples, additional } of markupReferenceComponents) {
    const entries = entriesByComponent.get(component)!;
    sections.push(`## ${name}`);
    for (const id of [...examples, ...(additional ?? []).map((entry) => entry.id)]) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`${component} has no example "${id}"`);
      const html = await renderExample(component, id);
      const { base, modifiers } = classesOf(html);
      sections.push(
        `### ${entry.title}`,
        entry.description,
        `Classes: ${base.map((value) => `\`${value}\``).join(', ') || 'none'}.`,
        `Modifier classes: ${modifiers.map((value) => `\`${value}\``).join(', ') || 'none'}.`,
        `Attributes: ${
          attributesOf(html)
            .map((value) => `\`${value}\``)
            .join(', ') || 'none'
        }.`,
        `Example \`${component}/${id}\`:`,
        `\`\`\`html\n${html}\n\`\`\``,
      );
    }
  }
  return `${sections.join('\n\n')}\n`;
}

if (import.meta.main) {
  const mode = process.argv[2];
  const reference = await renderMarkupReference();
  if (mode === '--write') {
    await writeFile(markupReferencePath, reference);
  } else if (mode === '--check') {
    const current = await readFile(markupReferencePath, 'utf8').catch(() => '');
    if (current !== reference) {
      console.error('markup-reference.md is stale. Run: bun scripts/markup-reference.ts --write');
      process.exit(1);
    }
  } else {
    process.stdout.write(reference);
  }
}
