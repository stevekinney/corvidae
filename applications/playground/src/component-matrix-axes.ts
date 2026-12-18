import {
  COMPOUND_COMPONENT_FAMILIES,
  COMPOUND_COMPONENT_PARENTS,
} from './shell-app/compound-families.generated.ts';

/**
 * The variant-by-size grid the theme builder draws above a component's examples (UX audit B13),
 * worked out from the component's generated JSON schema (`.metadata/<name>/schema.json`) when
 * the playground is built, never at runtime. The examples show a component in use; the grid
 * shows every variant at every size, and each state a prop can set, so a size or state token
 * has somewhere to land.
 *
 * Only a component that draws a plain instance from scalar props gets a grid. A required id or
 * text prop is filled (an `id` with one unique to the cell, a label or title with the cell's words), and a
 * required `children` takes the words too; a component with any other required prop, an `open`
 * prop (an overlay that draws nothing closed) or an array prop (data it would draw empty) gets
 * none. `theme-preview-matrix.test.ts` mounts every component this admits, so one the rule
 * admits but cannot draw fails there.
 */

export type MatrixAxis = {
  prop: string;
  values: readonly string[];
  /** The schema's default, drawn for the states; the first value when it has none. */
  initial: string;
};

export type ComponentMatrix = {
  /** Variant-like values, one row each. */
  rows: MatrixAxis | null;
  /** Size-like values, one column each. */
  columns: MatrixAxis | null;
  /** Boolean props drawn once each, at the rows' and columns' initial values. */
  states: readonly string[];
  /** How a cell gets its words: a `label` prop, its children, or none at all. */
  text: 'label' | 'children' | 'none';
  /** Required string props: `id` gets one unique to the cell, any other the cell's words. */
  filled: readonly string[];
  /** An `ariaLabel` prop, which each cell fills with its words so the control is named. */
  named: boolean;
};

const ROW_PROPS = ['variant', 'tone', 'appearance'] as const;
const COLUMN_PROPS = ['size', 'density'] as const;
/** Required props a cell can fill: an id, or words. A URL, a patch or a date it cannot. */
const TEXT_SLOTS = new Set(['id', 'label', 'title', 'description', 'name', 'heading']);
const STATE_PROPS = [
  'disabled',
  'loading',
  'invalid',
  'readonly',
  'checked',
  'indeterminate',
  'selected',
  'pressed',
] as const;

type SchemaProperty = { type?: unknown; enum?: unknown; default?: unknown };
type UnsupportedProp = { name?: unknown; required?: unknown };

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function propertyOf(properties: Record<string, unknown>, name: string): SchemaProperty | null {
  return Object.hasOwn(properties, name) ? (recordOf(properties[name]) as SchemaProperty) : null;
}

function axisOf(properties: Record<string, unknown>, names: readonly string[]): MatrixAxis | null {
  for (const name of names) {
    const property = propertyOf(properties, name);
    const values = property?.enum;
    if (!Array.isArray(values) || values.length < 2) continue;
    if (!values.every((value): value is string => typeof value === 'string')) continue;
    const initial =
      typeof property?.default === 'string' && values.includes(property.default)
        ? property.default
        : values[0]!;
    return { prop: name, values, initial };
  }
  return null;
}

/** The grid a component's schema allows, or null when it gets none. */
export function matrixFromSchema(schema: unknown): ComponentMatrix | null {
  const root = recordOf(schema);
  const properties = recordOf(root['properties']);
  const filled: string[] = [];
  for (const name of Array.isArray(root['required']) ? root['required'] : []) {
    if (typeof name !== 'string' || !TEXT_SLOTS.has(name)) return null;
    if (propertyOf(properties, name)?.type !== 'string') return null;
    filled.push(name);
  }
  const unsupported = recordOf(root['metadata'])['unsupportedProps'];
  const snippets: UnsupportedProp[] = Array.isArray(unsupported)
    ? unsupported.map((entry) => recordOf(entry) as UnsupportedProp)
    : [];
  if (snippets.some((entry) => entry.required === true && entry.name !== 'children')) return null;
  if (propertyOf(properties, 'open') !== null) return null;
  if (Object.values(properties).some((property) => recordOf(property)['type'] === 'array')) {
    return null;
  }
  const rows = axisOf(properties, ROW_PROPS);
  const columns = axisOf(properties, COLUMN_PROPS);
  if (rows === null && columns === null) return null;
  const states = STATE_PROPS.filter((name) => propertyOf(properties, name)?.type === 'boolean');
  const text =
    propertyOf(properties, 'label')?.type === 'string'
      ? 'label'
      : snippets.some((entry) => entry.name === 'children')
        ? 'children'
        : 'none';
  // Children required beside a label are the component's structure (its options), not words.
  const childrenRequired = snippets.some(
    (entry) => entry.name === 'children' && entry.required === true,
  );
  if (childrenRequired && text === 'label') return null;
  const named = propertyOf(properties, 'ariaLabel')?.type === 'string';
  return { rows, columns, states, text, filled, named };
}

/**
 * Components the rule admits that still cannot draw a cell alone, each with its reason. The
 * mount test (`theme-preview-matrix.test.ts`) is what finds them.
 */
const NO_GRID: Readonly<Record<string, string>> = {
  'floating-action': 'Its filled shape needs an accessible name its schema does not list.',
  'json-schema-editor': 'Each cell would be a whole editor.',
};

/**
 * The grid for one component: none for a compound root or part, which draws only with its
 * parts or inside its root, nor for one `NO_GRID` names; otherwise what its schema allows.
 */
export function componentMatrix(name: string, schema: unknown): ComponentMatrix | null {
  if (Object.hasOwn(NO_GRID, name)) return null;
  if (Object.hasOwn(COMPOUND_COMPONENT_FAMILIES, name)) return null;
  if (Object.hasOwn(COMPOUND_COMPONENT_PARENTS, name)) return null;
  return matrixFromSchema(schema);
}
