/// <reference lib="dom" />
/**
 * What every Cinder component must do on a page that is never hydrated (COR-3480; the rules are in
 * `components/foundation/src/_internal/PLATFORM-POLICY.md`). The components come from their
 * metadata and the pages from their examples, so a new component is held to the rules without
 * being added to a list.
 *
 * The server part (`src/unhydrated-contract.integration.test.ts`) judges `content-in-html`,
 * `field-submits` and `form-submits` from the server HTML. The browser part
 * (`components/core/browser/tests/unhydrated-contract.playwright.ts`) judges them again on the
 * page a browser builds, and `content-visible` from computed style. Both run {@link judgeDocument}.
 *
 * To know what an example passes to a component, each example is compiled from an instrumented
 * copy of its source:
 *
 * - every literal text written inside a component's default children starts with a marker, so it
 *   is either in the HTML or it is not, whatever the same words appear in elsewhere;
 * - every component that takes a field name is given one if the example gives none, and reports
 *   the name it was rendered with, and whether it was disabled or locked;
 * - every form the example writes, and every component whose props are form attributes, carries
 *   {@link CALLER_FORM}, so only a form a component draws itself is judged.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import {
  cinderExampleRoots,
  CORE_ROOT,
  resolvePackageComponents,
} from '@lostgradient/component-tooling/scripts/lib/component-families.ts';
import {
  readComponentMeta,
  type UnhydratedExemption,
  type UnhydratedRule,
} from '@lostgradient/component-tooling/scripts/lib/component-meta.ts';
import { componentMetadataPath } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import { renderSvelteBatchOnServer, type ServerBatchResult } from '@lostgradient/testing';
import { compile, parse } from 'svelte/compiler';

const REPOSITORY_ROOT = join(CORE_ROOT, '..', '..');

export const SERVER_RULES = ['content-in-html', 'field-submits', 'form-submits'] as const;
export const BROWSER_RULES = ['content-visible'] as const;

/** Marks a form the caller wrote, which the caller submits as it likes. */
const CALLER_FORM = 'data-caller-form';

export type ContractComponent = {
  id: string;
  /** Whether it is a form control whose props name the field it submits. */
  takesFieldName: boolean;
  /** Whether its props are a form's attributes, so the form it draws is the caller's. */
  takesFormAttributes: boolean;
  /** Whether it takes children, whose text the rules ask to see in the HTML. */
  takesChildren: boolean;
  /** Whether it is Chat's, Editor's or Terminal's, which class their elements bare. */
  otherPackage: boolean;
  /** The classes its markup writes, without element or modifier. */
  drawnClasses: readonly string[];
  exemptions: readonly UnhydratedExemption[];
};

export type Violation = {
  component: string;
  /** `server-render` is an example that threw, which no exemption covers. */
  rule: UnhydratedRule | 'server-render';
  /** The example's path from the repository root. */
  example: string;
  detail: string;
};

export type Example = { component: string; path: string };

/**
 * A text or expression an example passes as children, and the components around it, outermost
 * first. `lists` reports the length of each `{#each}` around it: over an empty list, nothing is
 * passed.
 */
type PassedText = { marker: string; text: string; chain: readonly string[]; lists: number[] };

type FieldProbe = {
  component: string;
  nameKey: number;
  /** Reports whether the field was rendered disabled, when the example says it may be. */
  disabledKeys: number[];
  /** The same for a field the person cannot change, which still submits its value. */
  lockedKeys: number[];
  /** The same for a field that is loading, which some components draw disabled until it is done. */
  loadingKeys: number[];
};

export type InstrumentedExample = {
  source: string;
  texts: PassedText[];
  fields: FieldProbe[];
  /** Every component tag the example writes. */
  tags: Set<string>;
};

export type RenderedExample = Example & InstrumentedExample & ServerBatchResult;

/** Props that extend a native control's attributes take its `name` without declaring one. */
const FIELD_ATTRIBUTES = /HTML(?:Input|Textarea|Select)Attributes/u;
const FORM_ATTRIBUTES = /HTMLFormAttributes/u;

/** The packages beside Cinder whose components keep their own examples under `src/lib`. */
const OTHER_PACKAGES = readdirSync(join(REPOSITORY_ROOT, 'components'))
  .map((name) => join(REPOSITORY_ROOT, 'components', name))
  .filter((root) => existsSync(join(root, 'src', 'lib', 'components')))
  .toSorted();
const otherComponentRoots = OTHER_PACKAGES.map((root) => join(root, 'src', 'lib', 'components'));

/** Every component the rules bind: Cinder's and the other packages'. */
function resolveContractComponents() {
  const cinder = resolvePackageComponents(CORE_ROOT, REPOSITORY_ROOT, { includeFamilies: true });
  const others = OTHER_PACKAGES.flatMap((packageRoot) => {
    const root = join(packageRoot, 'src', 'lib', 'components');
    return readdirSync(root)
      .filter((id) => existsSync(join(root, id, `${id}.meta.json`)))
      .map((id) => ({ id, directory: join(root, id), packageRoot }));
  });
  return [
    ...cinder.map((component) => ({ ...component, cinder: true })),
    ...others.map((component) => ({ ...component, cinder: false })),
  ];
}

/** Each component that records an exemption, and the rules it records, from its metadata. */
export function declaredExemptions(): { component: string; rules: UnhydratedRule[] }[] {
  return resolveContractComponents().flatMap(({ id, directory }) => {
    const read = readComponentMeta(directory, id);
    const exemptions = read.ok ? read.metadata.unhydratedExemptions : undefined;
    return exemptions === undefined
      ? []
      : [{ component: id, rules: exemptions.map(({ rule }) => rule) }];
  });
}

/** A class without its element or modifier: `cinder-table` of `cinder-table__cell--selection`. */
const baseOf = (name: string) => name.replace(/(?:__|--).*$/u, '');

const WHOLE_CLASSES = /^(?:\s*cinder-[a-z0-9_-]+)+\s*$/u;

/** The classes a component's own source writes, on its elements and on what it hands a class. */
function drawnClasses(directory: string): string[] {
  const classes = new Set<string>();
  const files = new Bun.Glob('**/*.svelte').scanSync({ cwd: directory, absolute: true });
  for (const path of files) {
    if (/\/(?:examples|tests?)\/|\/_|\.(?:test|fixture)\./u.test(path.slice(directory.length))) {
      continue;
    }
    const source = readFileSync(path, 'utf8');
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (typeof value !== 'object' || value === null) return;
      const node = value as Node;
      if (node.type === 'Attribute' && (node as Attribute).name === 'class') {
        const written = source.slice(node.start, node.end);
        for (const [name] of written.matchAll(/[a-z][a-z0-9_]*-[a-z0-9_-]+/gu)) {
          classes.add(baseOf(name));
        }
      }
      // A class a script builds up is a whole string of them; a selector, which opens with a dot,
      // is someone else's class being looked for.
      const literal = (node as { value?: unknown }).value;
      if (node.type === 'Literal' && typeof literal === 'string' && WHOLE_CLASSES.test(literal)) {
        for (const name of literal.trim().split(/\s+/u)) classes.add(baseOf(name));
      }
      Object.values(node).forEach(visit);
    };
    const { module, instance, fragment } = parse(source, { modern: true }) as unknown as Node;
    visit([module, instance, fragment]);
  }
  return [...classes];
}

/** Whether a class names the component by the rule its package follows. */
const namedBy = ({ id, otherPackage }: ContractComponent, name: string) =>
  name === `cinder-${id}` || (otherPackage && (name === id || name.startsWith(`${id}-`)));

/**
 * The classes that name no component, of a component none of whose classes name it: `Segment`
 * draws `cinder-segmented-control-option`, which would otherwise be judged as the control around
 * it. A class more than one component writes belongs to none of them.
 */
function classOwners(components: ReadonlyMap<string, ContractComponent>): Record<string, string> {
  const all = [...components.values()];
  const writers = new Map<string, number>();
  for (const name of all.flatMap(({ drawnClasses: drawn }) => drawn)) {
    writers.set(name, (writers.get(name) ?? 0) + 1);
  }
  const owners: Record<string, string> = {};
  for (const component of all) {
    if (component.drawnClasses.some((name) => namedBy(component, name))) continue;
    for (const name of component.drawnClasses) {
      const named = all.some((other) => namedBy(other, name));
      if (name.startsWith('cinder-') && !named && writers.get(name) === 1) {
        owners[name] = component.id;
      }
    }
  }
  return owners;
}

/**
 * The components the judge knows no element of, so what they draw is judged as whatever surrounds
 * it, and, for each, the other components whose exemptions would cover its classed elements.
 */
export function unjudgedComponents(
  components: ReadonlyMap<string, ContractComponent>,
): { id: string; coveredBy: string[] }[] {
  const owning = new Set(Object.values(classOwners(components)));
  const all = [...components.values()];
  return all
    .filter(
      (component) =>
        !owning.has(component.id) &&
        !component.drawnClasses.some((name) => namedBy(component, name)),
    )
    .map((component) => ({
      id: component.id,
      coveredBy: all
        .filter(
          (other) =>
            other.exemptions.length > 0 &&
            component.drawnClasses.some((name) => namedBy(other, name)),
        )
        .map(({ id }) => id),
    }))
    .toSorted((left, right) => left.id.localeCompare(right.id));
}

/** Every component the rules bind, from its metadata, and the metadata that does not read. */
export function discoverContractComponents(): {
  components: Map<string, ContractComponent>;
  errors: string[];
} {
  const components = new Map<string, ContractComponent>();
  const errors: string[] = [];
  for (const { id, directory, packageRoot, cinder } of resolveContractComponents()) {
    const read = readComponentMeta(directory, id);
    if (!read.ok) {
      errors.push(`${id}: ${read.error.reason}`);
      continue;
    }
    const typesPath = join(directory, `${id}.types.ts`);
    const types = existsSync(typesPath) ? readFileSync(typesPath, 'utf8') : '';
    // Cinder's schemas are generated before this runs, and one that is missing fails loudly. The
    // other packages file no component as `form`, so an optional `name` in their types makes one.
    const schema = (
      cinder
        ? JSON.parse(readFileSync(componentMetadataPath(packageRoot, id, 'schema'), 'utf8'))
        : {}
    ) as { properties?: Record<string, unknown> };
    components.set(id, {
      id,
      takesFieldName: cinder
        ? read.metadata.category === 'form' &&
          (Object.hasOwn(schema.properties ?? {}, 'name') || FIELD_ATTRIBUTES.test(types))
        : /^\s+name\?:/mu.test(types),
      takesFormAttributes: FORM_ATTRIBUTES.test(types),
      takesChildren:
        Object.hasOwn(schema.properties ?? {}, 'children') || /\bchildren\??:/u.test(types),
      otherPackage: !cinder,
      drawnClasses: drawnClasses(directory),
      exemptions: read.metadata.unhydratedExemptions ?? [],
    });
  }
  return { components, errors };
}

/**
 * Pages only this contract renders, for content no public example shows, laid out as the examples
 * are: `<component>/examples/<name>.fixture.svelte`.
 */
const CONTRACT_FIXTURES = join(import.meta.dirname, '..', 'unhydrated-contract');

/** Every example and contract fixture of every component, by the directory it sits in. */
export function contractExamples(): Example[] {
  const roots = [...cinderExampleRoots(CORE_ROOT), ...otherComponentRoots, CONTRACT_FIXTURES];
  return roots.flatMap((root) =>
    readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'examples')))
      .flatMap((entry) =>
        readdirSync(join(root, entry.name, 'examples'))
          .filter((file) => /\.(?:example|fixture)\.svelte$/u.test(file))
          .toSorted()
          .map((file) => ({
            component: entry.name,
            path: join(root, entry.name, 'examples', file),
          })),
      ),
  );
}

/**
 * Every component's stylesheet, as an application that imports them all has them: the fixture
 * host's page holds only what its own fixtures import.
 */
export async function allComponentStyles(): Promise<string> {
  // The other packages' components import their own stylesheets, which have no one entry point,
  // and style the rest in the component, which a server render leaves out.
  const filesIn = (pattern: string) =>
    otherComponentRoots.flatMap((root) =>
      [...new Bun.Glob(pattern).scanSync({ cwd: root, absolute: true })].toSorted(),
    );
  const others = filesIn('**/*.css');
  const blocks = filesIn('**/*.svelte')
    .filter((path) => !/\/(?:examples|tests?)\/|\.(?:test|fixture)\./u.test(path))
    .map((path) => {
      // The same file name and root as the server render, so the scoped classes match.
      const options = { filename: path, rootDir: process.cwd(), generate: 'server' } as const;
      return compile(readFileSync(path, 'utf8'), options).css?.code ?? '';
    });
  const sheets = [join(CORE_ROOT, 'src', 'styles', 'all.css'), ...others];
  const styles = await Promise.all(
    sheets.map(async (sheet) => {
      const bundle = await Bun.build({ entrypoints: [sheet] });
      const outputs = await Promise.all(bundle.outputs.map((output) => output.text()));
      return outputs.join('\n');
    }),
  );
  return [...styles, ...blocks].join('\n');
}

/** A short, stable name for an example: `accordion/basic`. */
export function exampleName(path: string): string {
  const name = basename(path).replace(/\.(?:example|fixture)\.svelte$/u, '');
  return `${basename(dirname(dirname(path)))}/${name}`;
}

type Node = Record<string, unknown> & { type: string; start: number; end: number };
type Attribute = Node & { name?: string; value?: unknown };

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value;
}

function childrenOf(fragment: unknown): Node[] {
  return isNode(fragment) && Array.isArray(fragment['nodes']) ? (fragment['nodes'] as Node[]) : [];
}

function kebabCase(name: string): string {
  return name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, '-').toLowerCase();
}

/** The local names an example imports from Cinder, mapped to the name each is exported as. */
function cinderImports(root: Node): Map<string, string> {
  const imports = new Map<string, string>();
  for (const script of [root['module'], root['instance']]) {
    if (!isNode(script)) continue;
    const program = script['content'] as { body: Node[] };
    for (const statement of program.body) {
      if (statement.type !== 'ImportDeclaration') continue;
      const from = String((statement['source'] as { value: unknown }).value);
      if (!from.startsWith('@lostgradient/')) continue;
      for (const specifier of statement['specifiers'] as Node[]) {
        const local = (specifier['local'] as { name: string }).name;
        const imported = specifier['imported'] as { name?: string } | undefined;
        imports.set(local, imported?.name ?? local);
      }
    }
  }
  return imports;
}

/**
 * `Accordion.Item` is `accordion-item`, `Tabs.Panel` is `tab-panel` and `RadioGroup.Radio` is
 * `radio`. A part with no component of its own answers as its root, but takes none of its facts.
 */
function componentOfTag(
  tag: string,
  imports: ReadonlyMap<string, string>,
  ids: ReadonlyMap<string, unknown>,
): { id: string; own: boolean } | undefined {
  const [local = '', member] = tag.split('.');
  const root = imports.get(local);
  if (root === undefined) return undefined;
  const own =
    member === undefined
      ? [kebabCase(root)]
      : [kebabCase(root + member), kebabCase(root.replace(/s$/u, '') + member), kebabCase(member)];
  const id = own.find((candidate) => ids.has(candidate));
  if (id !== undefined) return { id, own: true };
  return ids.has(kebabCase(root)) ? { id: kebabCase(root), own: false } : undefined;
}

function attributesOf(node: Node): Attribute[] {
  return (node['attributes'] as Attribute[] | undefined) ?? [];
}

function attribute(node: Node, name: string): Attribute | undefined {
  return attributesOf(node).find((entry) => entry.type === 'Attribute' && entry.name === name);
}

/** The JavaScript an attribute's value stands for, as written in `source`. */
function attributeExpression(source: string, node: Attribute): string {
  if (node.value === true) return 'true';
  const parts = (Array.isArray(node.value) ? node.value : [node.value]) as Node[];
  const written = parts.map((part) => {
    if (part.type === 'Text') return JSON.stringify(part['data']);
    const expression = part['expression'] as Node;
    return `(${source.slice(expression.start, expression.end)})`;
  });
  return written.join(' + ');
}

/** `source` with its passed text marked, its fields named and probed, and its own forms marked. */
export function instrumentExample(
  source: string,
  components: ReadonlyMap<string, ContractComponent>,
): InstrumentedExample {
  const root = parse(source, { modern: true }) as unknown as Node;
  const imports = cinderImports(root);
  const edits: { start: number; end: number; text: string }[] = [];
  const texts: PassedText[] = [];
  const fields: FieldProbe[] = [];
  const tags = new Set<string>();
  let probes = 0;

  const insert = (at: number, text: string) => edits.push({ start: at, end: at, text });

  /** Replaces the attribute with one that reports its value, adding it when `fallback` is given. */
  function probe(node: Node, name: string, fallback?: string): number | undefined {
    const written = attribute(node, name);
    if (written === undefined && fallback === undefined) return undefined;
    const key = probes++;
    const expression = written === undefined ? fallback! : attributeExpression(source, written);
    const text = `${name}={globalThis.__serverProbe(${key}, ${expression})}`;
    if (written !== undefined) edits.push({ start: written.start, end: written.end, text });
    else {
      const last = attributesOf(node).at(-1);
      insert(last?.end ?? node.start + 1 + String(node['name']).length, ` ${text}`);
    }
    return key;
  }

  /**
   * Whether `name` has no effect on this use: a single-choice `SegmentedControl` used as navigation
   * or as tabs picks a place or a panel, not a value. One the example names is still judged.
   */
  function picksAPlace(id: string, node: Node): boolean {
    if (id !== 'segmented-control' || attribute(node, 'name') !== undefined) return false;
    const written = (name: string) => {
      const found = attribute(node, name);
      return found === undefined ? undefined : attributeExpression(source, found);
    };
    const variant = written('variant');
    return (
      (variant === '"navigation"' || variant === '"tablist"') &&
      written('selectionMode') !== '"multiple"'
    );
  }

  type Context = {
    chain: readonly string[];
    passed: boolean;
    disabled: boolean;
    lists: number[];
  };

  /** Marks the place, so whether it is drawn shows in the HTML whatever it evaluates to. */
  function mark(at: number, text: string, { chain, lists }: Context): void {
    const marker = `\uE000${texts.length}\uE001`;
    insert(at, marker);
    texts.push({ marker, text, chain, lists });
  }

  function walk(node: Node, context: Context): void {
    switch (node.type) {
      case 'Text': {
        const data = String(node['data']).replaceAll(/\s+/gu, ' ').trim();
        if (!context.passed || context.chain.length === 0 || data === '') return;
        mark(
          node.start + Math.max(0, source.slice(node.start, node.end).search(/\S/u)),
          data,
          context,
        );
        return;
      }
      case 'ExpressionTag':
      case 'HtmlTag': {
        if (!context.passed || context.chain.length === 0) return;
        mark(node.start, source.slice(node.start, node.end), context);
        return;
      }
      case 'Component': {
        const found = componentOfTag(String(node['name']), imports, components);
        const chain = found === undefined ? context.chain : [...context.chain, found.id];
        const facts = found?.own === true ? components.get(found.id) : undefined;
        const disabled = context.disabled || attribute(node, 'disabled') !== undefined;
        if (found !== undefined) tags.add(found.id);
        // Inside something disabled, a field submits nothing by design.
        if (facts?.takesFieldName && !context.disabled && !picksAPlace(facts.id, node)) {
          const nameKey = probe(node, 'name', `'unhydrated-field-${probes}'`)!;
          // An example's `disabled` can be false; the render says which it was.
          const reported = (names: string[]) => names.flatMap((name) => probe(node, name) ?? []);
          fields.push({
            component: facts.id,
            nameKey,
            disabledKeys: reported(['disabled']),
            lockedKeys: reported(['readonly', 'readOnly', 'pending']),
            loadingKeys: reported(['loading']),
          });
        }
        if (facts?.takesFormAttributes && attribute(node, CALLER_FORM) === undefined) {
          insert(node.start + 1 + String(node['name']).length, ` ${CALLER_FORM}=""`);
        }
        // Content a caller asks to render lazily is not expected in the server HTML.
        if (attribute(node, 'lazy') !== undefined) return;
        for (const child of childrenOf(node['fragment']))
          walk(child, { ...context, chain, disabled });
        return;
      }
      case 'SnippetBlock': {
        const name = (node['expression'] as { name: string }).name;
        // A named snippet is drawn when the component chooses to, so its text is not judged.
        const passed = name === 'children' && context.passed;
        for (const child of childrenOf(node['body'])) walk(child, { ...context, passed });
        return;
      }
      case 'RegularElement': {
        const tag = String(node['name']);
        if (tag === 'style' || tag === 'script') return;
        if (tag === 'form') insert(node.start + 1 + tag.length, ` ${CALLER_FORM}=""`);
        const passed = context.passed && attribute(node, 'hidden') === undefined;
        const disabled = context.disabled || attribute(node, 'disabled') !== undefined;
        for (const child of childrenOf(node['fragment'])) {
          walk(child, { ...context, passed, disabled });
        }
        return;
      }
      // The caller's own condition decides what is passed inside these.
      case 'IfBlock':
        for (const branch of [node['consequent'], node['alternate']]) {
          for (const child of childrenOf(branch)) walk(child, { ...context, passed: false });
        }
        return;
      case 'AwaitBlock':
        for (const branch of [node['pending'], node['then'], node['catch']]) {
          for (const child of childrenOf(branch)) walk(child, { ...context, passed: false });
        }
        return;
      case 'EachBlock': {
        const list = node['expression'] as Node;
        const key = probes++;
        const written = source.slice(list.start, list.end);
        const report = `globalThis.__serverProbe(${key}, (list)?.length ?? (list)?.size)`;
        edits.push({
          start: list.start,
          end: list.end,
          text: `((list) => (${report}, list))(${written})`,
        });
        const lists = [...context.lists, key];
        for (const child of childrenOf(node['body'])) walk(child, { ...context, lists });
        for (const child of childrenOf(node['fallback'])) {
          walk(child, { ...context, passed: false });
        }
        return;
      }
      default:
        for (const child of childrenOf(node['fragment'])) walk(child, context);
    }
  }

  for (const node of childrenOf(root['fragment'])) {
    walk(node, { chain: [], passed: true, disabled: false, lists: [] });
  }

  const instrumented = edits
    .toSorted((left, right) => right.start - left.start)
    .reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source);
  return { source: instrumented, texts, fields, tags };
}

/** Instruments every example and server-renders them all in one process. */
export async function renderContractExamples(
  components: ReadonlyMap<string, ContractComponent>,
  examples: readonly Example[] = contractExamples(),
): Promise<RenderedExample[]> {
  const instrumented = examples.map((example) => ({
    ...example,
    ...instrumentExample(readFileSync(example.path, 'utf8'), components),
  }));
  const results = await renderSvelteBatchOnServer(
    instrumented.map(({ path, source }) => ({ sourcePath: path, source })),
  );
  return instrumented.map((example, index) => ({ ...example, ...results[index]! }));
}

/**
 * The components no example renders, by tag, directory or class, so none of the rules were tried
 * on them. A new component fails here until an example shows it.
 */
export function unrenderedComponents(
  components: ReadonlyMap<string, ContractComponent>,
  rendered: readonly RenderedExample[],
): string[] {
  const seen = new Set<string>();
  for (const { component, tags, html = '' } of rendered) {
    seen.add(component);
    for (const tag of tags) seen.add(tag);
    for (const [, id] of html.matchAll(/cinder-([a-z0-9-]+?)(?:__|--|[\s"])/gu)) seen.add(id!);
  }
  return [...components.keys()].filter((id) => !seen.has(id));
}

/**
 * The components that take children and that no example gives any text the server rules can trace:
 * what is in an `{#if}`, an `{#await}` or a named snippet, or nothing at all. They are reported, so
 * a component with no checked text does not look covered.
 */
export function untracedComponents(
  components: ReadonlyMap<string, ContractComponent>,
  rendered: readonly RenderedExample[],
): string[] {
  const traced = new Set(rendered.flatMap(({ texts }) => texts.flatMap(({ chain }) => chain)));
  return [...components.values()]
    .filter(({ id, takesChildren }) => takesChildren && !traced.has(id))
    .map(({ id }) => id)
    .toSorted();
}

/** What {@link judgeDocument} needs to know of an example: plain data, so a page can be sent it. */
export type JudgeInput = {
  texts: PassedText[];
  fields: FieldProbe[];
  records: [number, unknown][];
  /** Every component id, to read an element's component from its class. */
  ids: string[];
  /** The ids of them that bare classes name. */
  others: string[];
  /** Classes that name no component, and the one that draws each: {@link classOwners}. */
  owners: Record<string, string>;
  /** The component to blame where no class says which. */
  fallback: string;
  callerForm: string;
  /** The example's source, which tells a caller's words from the component's own. */
  source: string;
  /** Whether to judge what the styles hide, which only a browser can. */
  visibility: boolean;
};

export type Finding = { component: string; rule: UnhydratedRule; detail: string };

/**
 * What a document breaks. It reads nothing outside itself and its arguments, so the browser part
 * can run it in the page (`page.evaluate`).
 */
export function judgeDocument(input: JudgeInput, root: Document = document): Finding[] {
  const ids = new Set(input.ids);
  const findings: Finding[] = [];
  const report = (component: string, rule: UnhydratedRule, detail: string) =>
    findings.push({ component, rule, detail });
  const scope = root.querySelector('#app') ?? root.body;
  const quoted = (text: string) =>
    JSON.stringify(text.length > 80 ? `${text.slice(0, 79)}…` : text);
  // Chat, Editor and Terminal class their elements bare, `diff-viewer__line` or
  // `chat-tool-call-list`, so the longest of their ids such a class opens with names it. Plain
  // `chat-` is a prefix anyone might write, so it counts in Chat's own examples alone. One on a
  // Cinder element, as Chat puts on the list it folds, outranks that element's own class.
  const opens = (name: string, id: string) =>
    name.startsWith(id) && /^(?:$|-|__)/u.test(name.slice(id.length));
  const bare = input.others
    .filter((id) => id !== 'chat' || input.fallback === 'chat')
    .toSorted((left, right) => right.length - left.length);
  const componentOf = (element: Element | null): string | undefined => {
    for (let current = element; current !== null; current = current.parentElement) {
      const classes = [...current.classList];
      const named = bare.find((id) => classes.some((name) => opens(name, id)));
      if (named !== undefined) return named;
      for (const name of classes) {
        const id = /^cinder-(.+?)(?:__|--|$)/u.exec(name)?.[1];
        if (id !== undefined && ids.has(id)) return id;
        const owner = input.owners[name.replace(/(?:__|--).*$/u, '')];
        if (owner !== undefined) return owner;
      }
    }
    return undefined;
  };

  // Text passed as children. The outermost component of which none of the text inside it is there
  // lost it, so a closed container answers for what it holds; when every one drew some, the
  // innermost did.
  const written = scope.textContent ?? '';
  const present = input.texts.filter(({ marker }) => written.includes(marker));
  const lengths = (key: number) => input.records.filter(([each]) => each === key);
  const empty = (key: number) => {
    const reported = lengths(key);
    return reported.length > 0 && reported.every(([, length]) => length === 0);
  };
  for (const lost of input.texts) {
    if (present.includes(lost) || lost.lists.some(empty)) continue;
    const drawsSomething = (depth: number) =>
      present.some((other) =>
        lost.chain.slice(0, depth + 1).every((component, at) => other.chain[at] === component),
      );
    const component = lost.chain.find((_, depth) => !drawsSomething(depth)) ?? lost.chain.at(-1)!;
    report(component, 'content-in-html', `${quoted(lost.text)} is not in the server HTML`);
  }

  // Fields. A disabled one submits nothing by design, and one nobody may change needs no control to
  // change it with, only to submit its value.
  const reported = new Map<number, unknown[]>();
  for (const [key, value] of input.records) {
    reported.set(key, [...(reported.get(key) ?? []), value]);
  }
  const everTrue = (keys: number[]) => keys.some((key) => reported.get(key)?.some(Boolean));
  const isDrawn = (control: Element) => {
    if (control.closest('[inert], [hidden], template') !== null) return false;
    const type = control.getAttribute('type')?.toLowerCase() ?? '';
    if (control.localName === 'button') return type === '' || type === 'submit';
    return !['hidden', 'button', 'reset', 'image'].includes(type);
  };
  const isOperable = (control: Element) =>
    isDrawn(control) && control.closest('[disabled]') === null;
  const controls = [...scope.querySelectorAll('input, select, textarea, button')];
  for (const { component, nameKey, disabledKeys, lockedKeys, loadingKeys } of input.fields) {
    if (everTrue(disabledKeys)) continue;
    const locked = everTrue(lockedKeys);
    // Its control has to be drawn, disabled: a loading field that draws none is still reported.
    const loading = everTrue(loadingKeys);
    for (const name of new Set(reported.get(nameKey) ?? [])) {
      if (typeof name !== 'string' || name === '') continue;
      // A composite field submits its parts under `<name>.<part>`.
      const submits = controls.some((control) => {
        const own = control.getAttribute('name') ?? '';
        return (
          (own === name || own.startsWith(`${name}.`)) &&
          (locked ||
            (loading && isDrawn(control) && control.matches(':disabled')) ||
            isOperable(control))
        );
      });
      if (!submits) {
        report(component, 'field-submits', `no operable control submits the field ${quoted(name)}`);
      }
    }
  }

  // A form that is a whole Cinder component is submitted by whoever placed it: inside Chat's
  // markup, that is Chat.
  const formOwner = (form: Element) => {
    const own = componentOf(form) ?? input.fallback;
    const whole = form.classList.contains(`cinder-${own}`);
    return whole && componentOf(form.parentElement) === 'chat' ? 'chat' : own;
  };

  for (const form of scope.querySelectorAll(`form:not([${input.callerForm}])`)) {
    if (form.getAttribute('method')?.toLowerCase() === 'post' || form.hasAttribute('action')) {
      continue;
    }
    report(
      formOwner(form),
      'form-submits',
      `its <form class=${quoted(form.getAttribute('class') ?? '')}> has no method="post" or action`,
    );
  }

  if (!input.visibility) return findings;

  const style = (element: Element) => root.defaultView!.getComputedStyle(element);
  const hides = (element: Element) => {
    const { display, opacity, contentVisibility, overflowX, overflowY } = style(element);
    if (display === 'none' || opacity === '0' || contentVisibility === 'hidden') return true;
    // A clipping box with no size, as a collapsed region is. One that also never wraps is a
    // screen-reader caption or label, meant to be read and not seen.
    const clips = overflowX !== 'visible' || overflowY !== 'visible';
    if (!clips || (element.clientWidth > 0 && element.clientHeight > 0)) return false;
    return style(element).whiteSpace !== 'nowrap';
  };
  /** The outermost element that keeps `element` from being seen. */
  const hiderOf = (element: Element): Element | undefined => {
    const unseen = (at: Element) => /^(?:hidden|collapse)$/u.test(style(at).visibility);
    const invisible = unseen(element);
    let hider: Element | undefined;
    for (let at: Element | null = element; at !== null && at !== scope; at = at.parentElement) {
      if (hides(at) || (invisible && unseen(at))) hider = at;
    }
    return hider;
  };
  /**
   * Whether `element` can be seen once `from` is opened, when it is a closed `<details>`, along
   * with every closed `<details>` around it. The page is put back as it was before this returns.
   */
  const shownOnOpening = (element: Element, from: Element | null = element.parentElement) => {
    const closed: { details: Element; name: string | null }[] = [];
    for (let at = from; at !== null && at !== scope; at = at.parentElement) {
      if (at.localName !== 'details' || at.hasAttribute('open')) continue;
      const name = at.getAttribute('name');
      // Opening a named one would close another of its group.
      at.removeAttribute('name');
      at.setAttribute('open', '');
      closed.push({ details: at, name });
    }
    const shown = hiderOf(element) === undefined;
    for (const { details, name } of closed) {
      details.removeAttribute('open');
      if (name !== null) details.setAttribute('name', name);
    }
    return shown;
  };
  /** Hidden in a way the person can undo with no script. */
  const reachable = (element: Element) => {
    // Opening measures every closed `<details>` around the element at once, so it is asked once.
    let measured = false;
    for (let at: Element | null = element; at !== null && at !== scope; at = at.parentElement) {
      if (!measured && at.localName === 'details' && !at.hasAttribute('open')) {
        if (shownOnOpening(element)) return true;
        measured = true;
      }
      if (at.getAttribute('hidden') === 'until-found') return true;
      if (at.hasAttribute('popover') && at.id !== '' && !at.matches(':popover-open')) {
        if (root.querySelector(`[popovertarget="${CSS.escape(at.id)}"]`) !== null) return true;
      }
    }
    return false;
  };
  /**
   * Whether opening a closed `<details>` of the same component shows `element`, wherever it
   * stands in that component. Measured, never taken from a position or a class name.
   */
  const revealedBy = (component: Element | null, element: Element) =>
    component !== null &&
    [...component.querySelectorAll('details:not([open])')].some((details) =>
      shownOnOpening(element, details),
    );
  const textOf = (element: Element) =>
    [...element.childNodes]
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent ?? '')
      .join(' ')
      .replaceAll(/\uE000\d+\uE001/gu, '')
      .replaceAll(/\s+/gu, ' ')
      .trim();

  // A caller's words: marked children, or text the example writes. What a component words for
  // itself, such as a state it has not reached, is not the caller's content.
  const callers = (element: Element, text: string) => {
    const marked = [...element.childNodes].some(
      (node) => node.nodeType === 3 && node.textContent?.includes('\uE000') === true,
    );
    if (marked) return true;
    if (!/[\p{L}\p{N}]{2}/u.test(text)) return false;
    const literal = text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    // Not a piece of a longer word, number or date.
    const word = '[\\p{L}\\p{N}.:-]';
    return new RegExp(`(?<!${word})${literal}(?![\\p{L}\\p{N}])`, 'u').test(input.source);
  };

  type Content = { element: Element; key: string; what: string };
  const content: Content[] = [];
  for (const element of scope.querySelectorAll('*')) {
    // An option is read from its select, and the others are never drawn.
    if (element.closest('script, style, template, noscript, option, optgroup, title, datalist')) {
      continue;
    }
    if (element.localName === 'img' || element.getAttribute('role') === 'img') {
      const label = element.getAttribute('alt') ?? element.getAttribute('aria-label') ?? '';
      const source = element.getAttribute('src') ?? label;
      content.push({ element, key: `image:${source}`, what: `the image ${quoted(label)}` });
    }
    const text = textOf(element);
    if (text !== '' && callers(element, text)) {
      content.push({ element, key: `text:${text}`, what: `the text ${quoted(text)}` });
    }
  }
  const seen: Content[] = [];
  const hidden: (Content & { hider: Element })[] = [];
  for (const item of content) {
    const hider = hiderOf(item.element);
    if (hider === undefined) seen.push(item);
    else if (!reachable(item.element)) hidden.push({ ...item, hider });
  }
  for (const { element, hider, key, what } of hidden) {
    const component = componentOf(hider) ?? input.fallback;
    // A component that draws the same words twice, and lets CSS show one, hides nothing.
    const whole = element.closest(`.cinder-${component}`);
    if (revealedBy(whole, element)) continue;
    if (seen.some((other) => other.key === key && whole?.contains(other.element))) continue;
    // Nor does a copy kept out of use until it is wanted: the title a sticky bar repeats is
    // `aria-hidden`, and its actions are `inert`, while the reader has the originals.
    const copy = element.closest('[aria-hidden="true"], [inert]') !== null;
    if (copy && seen.some((other) => other.key === key)) continue;
    const by = `<${hider.localName} class=${quoted(hider.getAttribute('class') ?? '')}>`;
    const { display, visibility, opacity } = style(hider);
    const size = `${hider.clientWidth}x${hider.clientHeight}`;
    const how = `display: ${display}; visibility: ${visibility}; opacity: ${opacity}; box ${size}`;
    report(component, 'content-visible', `${what} is hidden by ${by} (${how})`);
  }
  return findings;
}

/** What {@link judgeDocument} is told about one rendered example. */
export function judgeInput(
  rendered: RenderedExample,
  components: ReadonlyMap<string, ContractComponent>,
  visibility: boolean,
): JudgeInput {
  const { texts, fields, records, component, source } = rendered;
  return {
    source: source.replaceAll(/\s+/gu, ' '),
    texts,
    fields,
    records,
    ids: [...components.keys()],
    others: [...components.values()].filter(({ otherPackage }) => otherPackage).map(({ id }) => id),
    owners: classOwners(components),
    fallback: component,
    callerForm: CALLER_FORM,
    visibility,
  };
}

/** Each finding as a violation of its example, a failed render among them. */
export function violationsOf(rendered: RenderedExample, findings: Finding[]): Violation[] {
  const example = relative(REPOSITORY_ROOT, rendered.path);
  if (rendered.html === undefined) {
    const detail = `did not server-render: ${rendered.error}`;
    return [{ component: rendered.component, rule: 'server-render', example, detail }];
  }
  return findings.map((finding) => ({ ...finding, example }));
}

/** What one example's server HTML breaks. `parseHtml` makes a document from a body. */
export function judgeServerRender(
  rendered: RenderedExample,
  components: ReadonlyMap<string, ContractComponent>,
  parseHtml: (html: string) => Document,
): Violation[] {
  const findings =
    rendered.html === undefined
      ? []
      : judgeDocument(judgeInput(rendered, components, false), parseHtml(rendered.html));
  return violationsOf(rendered, findings);
}

/** One line per component and rule, with how to see it. */
export function describeViolations(violations: readonly Violation[]): string[] {
  const groups = new Map<string, Violation[]>();
  for (const violation of violations) {
    const key = `${violation.component}: ${violation.rule}`;
    groups.set(key, [...(groups.get(key) ?? []), violation]);
  }
  return [...groups]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([key, group]) => {
      const examples = new Set(group.map((violation) => violation.example));
      return `${key} (${group.length} in ${examples.size} example(s)): ${group[0]!.detail}; see ${group[0]!.example}`;
    });
}

/**
 * The violations no exemption covers, and the exemptions for `rules` that no violation needs any
 * longer. Only the part that judges a rule can say its exemption is stale.
 */
export function compareExemptions(
  violations: readonly Violation[],
  components: ReadonlyMap<string, ContractComponent>,
  rules: readonly UnhydratedRule[],
): { unexpected: Violation[]; stale: string[] } {
  const exempt = (violation: Violation) =>
    components
      .get(violation.component)
      ?.exemptions.some((exemption) => exemption.rule === violation.rule) === true;
  const stale = [...components.values()].flatMap(({ id, exemptions }) =>
    exemptions
      .filter(
        ({ rule }) =>
          rules.includes(rule) &&
          !violations.some((violation) => violation.component === id && violation.rule === rule),
      )
      .map(({ rule }) => `${id}: ${rule} is exempted but no example breaks it`),
  );
  return { unexpected: violations.filter((violation) => !exempt(violation)), stale };
}
