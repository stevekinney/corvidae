/**
 * The token catalogue, built from the runtime's authoring catalogue: one row per public
 * token, grouped Foundations, then Semantic, then Components, then Source. The shell reads
 * `catalogueRows`, `rowsInGroup`, `filterRows`, `filterRowsBy`, `startingSelection`, and
 * `catalogueRowByPath`; every count here is derived from the runtime's data, never hardcoded.
 *
 * Values are not part of a row: Shipped and Draft values depend on the active context and
 * the draft, so the controller supplies them by CSS property.
 */

import {
  AUTHORING_CATALOGUE,
  PROFILES,
  type AuthoringRecord,
  type ProfileDefinition,
} from '@lostgradient/cinder/tokens/runtime';

import { readableCss } from './theme-color-model.ts';

export const CATALOGUE_GROUPS = [
  { id: 'foundations', label: 'Foundations' },
  { id: 'semantic', label: 'Colors' },
  { id: 'components', label: 'Components' },
  { id: 'source', label: 'Source' },
] as const;

export type CatalogueGroupId = (typeof CATALOGUE_GROUPS)[number]['id'];

export type CatalogueRow = {
  /** The dotted corpus path, the stable token identity. */
  path: string;
  /** A friendly name derived from the path. */
  name: string;
  cssProperty: string;
  /** The effective DTCG type, or `unknown` when the corpus declares none. */
  type: string;
  /** `light and dark` for a theme-aware token, `all contexts` otherwise. */
  context: string;
  group: CatalogueGroupId;
  /** What the token is for, in one sentence; empty when the corpus says nothing. */
  description: string;
  component: string | null;
  themeAware: boolean;
  /** How the token may be edited: its DTCG value, a trusted recipe, or CSS only. */
  edit: AuthoringRecord['disposition']['edit'];
  /** The shipped CSS value of a CSS-only token. */
  shippedCssValue: string | undefined;
  /** Token paths the shipped value aliases, each once however many modes use it; empty for a literal. */
  aliases: readonly string[];
  /** Public properties a trusted recipe reads. */
  recipeInputs: readonly string[];
  profile: ProfileDefinition | undefined;
};

function groupOf(record: AuthoringRecord): CatalogueGroupId {
  if (record.component !== null) return 'components';
  return record.category === 'color' ? 'semantic' : 'foundations';
}

/** A hyphen between two digits is a decimal step (`space.0-5` is the 0.5 step), not a word break. */
function readable(text: string): string {
  return text
    .replaceAll(/(\d)-(\d)/g, '$1\u0000$2')
    .replaceAll('.', ' ')
    .replaceAll('-', ' ')
    .replaceAll('\u0000', '.');
}

/** A token's name in words, for a path the catalogue lists or one Cinder no longer has. */
export function friendlyName(path: string): string {
  const words = readable(path);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The first sentence of a token's description: what the token is for. The rest is written for
 * Cinder's maintainers (why a value is what it is, and what it was before), up to 1,600
 * characters of it, and buried the editor. A stop inside a number (`1.4.11`) ends no sentence.
 */
function leadSentence(description: string): string {
  return /^.*?[.!?](?=\s+["`A-Z]|$)/s.exec(description)?.[0] ?? description;
}

function rowOf(record: AuthoringRecord): CatalogueRow {
  const provenance = record.variants[0]?.provenance;
  return {
    path: record.path,
    name: friendlyName(record.path),
    cssProperty: record.cssProperty,
    type: provenance?.effectiveType.type ?? 'unknown',
    context: record.themeAware ? 'light and dark' : 'all contexts',
    group: groupOf(record),
    description: record.description === 'unknown' ? '' : leadSentence(record.description),
    component: record.component,
    themeAware: record.themeAware,
    edit: record.disposition.edit,
    shippedCssValue: record.disposition.cssValue,
    aliases: [...new Set(record.variants.flatMap((variant) => variant.provenance.inputs.aliases))],
    recipeInputs: provenance?.inputs.recipes.map((input) => input.path) ?? [],
    profile: PROFILES[record.profile],
  };
}

/** The numeric step a CSS property ends in: `--cinder-space-0-5` is 0.5, `--cinder-space-1` is 1. */
function stepOf(cssProperty: string): number | undefined {
  const match = /-(\d+)(?:-(\d+))?$/.exec(cssProperty);
  if (match === null) return undefined;
  return Number(match[2] === undefined ? match[1] : `${match[1]}.${match[2]}`);
}

/**
 * Put each scale's members in step order, in the slots the scale already holds. The corpus
 * names the 1 step `space.one` (an integer key would reorder the JSON object), so source order
 * lists it after `space.32`. A scale whose steps are words (radius) keeps source order.
 */
function inStepOrder(records: readonly AuthoringRecord[]): AuthoringRecord[] {
  const ordered = [...records];
  const byScale = new Map<string, number[]>();
  ordered.forEach((record, index) => {
    if (record.scale === undefined) return;
    byScale.set(record.scale, [...(byScale.get(record.scale) ?? []), index]);
  });
  for (const slots of byScale.values()) {
    const members = slots.map((slot) => records[slot]!);
    const steps = members.map((record) => stepOf(record.cssProperty));
    if (steps.some((step) => step === undefined)) continue;
    const sorted = members
      .map((record, index) => ({ record, step: steps[index]! }))
      .toSorted((left, right) => left.step - right.step);
    slots.forEach((slot, index) => (ordered[slot] = sorted[index]!.record));
  }
  return ordered;
}

/** Every public token as a catalogue row: the authoring catalogue's order, scales in step order. */
export const catalogueRows: readonly CatalogueRow[] = inStepOrder(AUTHORING_CATALOGUE.records).map(
  rowOf,
);

export function rowsInGroup(group: CatalogueGroupId): readonly CatalogueRow[] {
  return catalogueRows.filter((row) => row.group === group);
}

/**
 * Words people search for that the token names do not use, and the term the names use instead:
 * Cinder calls the brand color the accent and corner rounding the radius.
 */
const SEARCH_SYNONYMS: Readonly<Record<string, string>> = {
  brand: 'accent',
  primary: 'accent',
  corner: 'radius',
  corners: 'radius',
  rounding: 'radius',
  roundness: 'radius',
  rounded: 'radius',
  typeface: 'font',
  margin: 'space',
  padding: 'space',
  spacing: 'space',
};

/**
 * Case-insensitive match over the friendly label, path, CSS property, type, and component. A
 * word Cinder names differently (`brand`, `corner`) also matches the term it uses.
 */
export function filterRows(rows: readonly CatalogueRow[], query: string): readonly CatalogueRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return rows;
  const needles = Object.hasOwn(SEARCH_SYNONYMS, needle)
    ? [needle, SEARCH_SYNONYMS[needle]!]
    : [needle];
  return rows.filter((row) =>
    [row.name, row.path, row.cssProperty, row.type, row.component ?? ''].some((field) =>
      needles.some((candidate) => field.toLowerCase().includes(candidate)),
    ),
  );
}

export type CatalogueFilters = {
  changed: boolean;
  alias: boolean;
  recipe: boolean;
  /** Colors only, across every group (COR-263). */
  color: boolean;
};
export const NO_FILTERS: CatalogueFilters = {
  changed: false,
  alias: false,
  recipe: false,
  color: false,
};

/**
 * The filters a `/theme-builder?filter=color` deep link asks for. Only known values count; the
 * documentation shell's color-panel entry point opens the catalogue this way.
 */
export function filtersFromSearch(search: string): CatalogueFilters {
  const requested = new URLSearchParams(search).getAll('filter');
  return { ...NO_FILTERS, color: requested.includes('color') };
}

/** The rows the catalogue lists: one group, or every color token when the color filter is on. */
export function rowsForView(
  group: CatalogueGroupId,
  filters: CatalogueFilters,
): readonly CatalogueRow[] {
  return filters.color ? catalogueRows.filter((row) => row.type === 'color') : rowsInGroup(group);
}

/** Narrow rows by the toggled filters; each active filter must hold. */
export function filterRowsBy(
  rows: readonly CatalogueRow[],
  filters: CatalogueFilters,
  changedPaths: ReadonlySet<string>,
): readonly CatalogueRow[] {
  if (!filters.changed && !filters.alias && !filters.recipe) return rows;
  return rows.filter(
    (row) =>
      (!filters.changed || changedPaths.has(row.path)) &&
      (!filters.alias || row.aliases.length > 0) &&
      (!filters.recipe || row.edit === 'recipe'),
  );
}

/** The first foundation token in source order: the last fallback for the starting selection. */
function firstFoundationPath(): string | null {
  return rowsInGroup('foundations')[0]?.path ?? null;
}

/** The token the builder opens on: the accent, the color most themes change first. */
const STARTING_TOKEN_PATH = 'accent.solid';

/**
 * The token a category opens on when the selection is elsewhere: one whose change shows, not
 * Space 0, which is always 0 (UX audit C4). Otherwise the first row the list shows.
 */
const GROUP_STARTS: Readonly<Partial<Record<CatalogueGroupId, string>>> = {
  semantic: STARTING_TOKEN_PATH,
  foundations: 'radius.medium',
};
export function groupStartPath(group: CatalogueGroupId): string | null {
  const named = GROUP_STARTS[group];
  if (named !== undefined && catalogueRowByPath(named)?.group === group) return named;
  return sectionsOf(rowsInGroup(group))[0]?.rows[0]?.row.path ?? null;
}

/** The starting token's group and path, falling back to the first color, then the first token. */
export function startingSelection(): { group: CatalogueGroupId; path: string | null } {
  const start = catalogueRowByPath(STARTING_TOKEN_PATH) ?? rowsInGroup('semantic')[0];
  if (start !== undefined) return { group: start.group, path: start.path };
  return { group: 'foundations', path: firstFoundationPath() };
}

type CatalogueSectionRow = {
  row: CatalogueRow;
  /** The row's name inside its section: the path after the section's own segment. */
  label: string;
};

export type CatalogueSection = {
  id: string;
  label: string;
  rows: readonly CatalogueSectionRow[];
};

/**
 * The order a category's sections appear in, the ones people change first at the top (UX audit
 * C4). Colors open on the brand color, then the surfaces, text and borders it sits among; sets
 * only a few products touch (terminal ANSI colors, the transparency checkerboard, scroll shadows,
 * skeletons) come last. Foundations open on corners, spacing and type; layering, toast padding
 * and tab size come last. A section not named here follows the named ones in catalogue order.
 */
const SECTION_ORDER: Readonly<Partial<Record<CatalogueGroupId, readonly string[]>>> = {
  semantic: [
    'accent',
    'surface',
    'text',
    'border',
    'control',
    'fill',
    'ring',
    'status',
    'severity',
    'chart',
    'selected',
    'polarity',
    'overlay',
    'scrollbar',
    'scroll-shadow',
    'skeleton',
    'terminal',
    'checker',
  ],
  foundations: [
    'radius',
    'space',
    'font',
    'leading',
    'tracking',
    'type',
    'type-role',
    'shadow',
    'border',
    'ring',
    'opacity',
    'ease',
    'motion',
    'density',
    'gap',
    'pad',
    'content',
    'list',
    'control',
    'overlay',
    'scrollbar',
    'shell',
    'touch',
    'toast',
    'z',
  ],
};

/** A step named in words (space.one) sorts with the numbers: one sits between 0.5 and 1.5. */
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const stepNumber = (label: string): number | undefined =>
  /^\d+(\.\d+)?$/.test(label)
    ? Number(label)
    : Object.hasOwn(NUMBER_WORDS, label)
      ? NUMBER_WORDS[label]
      : undefined;

/**
 * Split rows into the sections the token list shows: by component for component tokens, by
 * first path segment otherwise, in each category's section order. Inside a section, numbered
 * steps come first in numeric order (so `0.5` sits between `0` and `1`), then the rest in
 * catalogue order.
 */
export function sectionsOf(rows: readonly CatalogueRow[]): readonly CatalogueSection[] {
  const sections = new Map<string, CatalogueSectionRow[]>();
  for (const row of rows) {
    const id = row.component ?? row.path.split('.')[0]!;
    const rest = row.path.startsWith(`${id}.`) ? row.path.slice(id.length + 1) : row.path;
    const label = readable(rest);
    const list = sections.get(id) ?? [];
    list.push({ row, label });
    sections.set(id, list);
  }
  // The section of the token the builder opens on comes first (the accent leads Colors): a list
  // that opens on it at the top has nothing to scroll once the page is ready. Further down, the
  // list jumped to it a frame after the page appeared.
  const order = SECTION_ORDER[rows[0]?.group ?? 'semantic'] ?? [];
  const rank = (id: string): number => {
    const index = order.indexOf(id);
    return index === -1 ? order.length : index;
  };
  const ordered = [...sections].toSorted(([first], [second]) => rank(first) - rank(second));
  return ordered.map(([id, list]) => {
    const numeric = list
      .filter((entry) => stepNumber(entry.label) !== undefined)
      .toSorted((a, b) => stepNumber(a.label)! - stepNumber(b.label)!);
    const other = list.filter((entry) => !numeric.includes(entry));
    const words = readable(id);
    return {
      id,
      label: words.charAt(0).toUpperCase() + words.slice(1),
      rows: [...numeric, ...other].map(({ row, label }) => ({
        row,
        label: label.charAt(0).toUpperCase() + label.slice(1),
      })),
    };
  });
}

export function catalogueRowByPath(path: string | null): CatalogueRow | undefined {
  return path === null ? undefined : catalogueRows.find((row) => row.path === path);
}

const ROW_BY_PROPERTY = new Map(catalogueRows.map((row) => [row.cssProperty, row]));

/** The row a public `--cinder-*` property belongs to, or undefined for one it does not list. */
export function catalogueRowByProperty(property: string): CatalogueRow | undefined {
  return ROW_BY_PROPERTY.get(property);
}

/**
 * The list's short form of a value that reads other properties: the tokens it is made from,
 * named as the list names them ("same as radius.medium", "from accent.solid"), never a CSS
 * name such as var(--cinder-radius-md), which does not match the path (UX audit C3). A literal
 * color is written as the editor's field writes it; any other literal is returned as it is.
 */
export function describeValue(value: string): string {
  const properties = [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]!);
  if (properties.length === 0) return readableCss(value);
  const names = [...new Set(properties)].map(
    (property) => ROW_BY_PROPERTY.get(property)?.path ?? property.replace(/^--cinder-/, ''),
  );
  const expression = value.trim();
  if (expression.startsWith('var(') && names.length === 1) return `same as ${names[0]}`;
  if (expression.startsWith('color-mix(') && names.length > 1) return names.join(' + ');
  return `from ${names.join(' + ')}`;
}
