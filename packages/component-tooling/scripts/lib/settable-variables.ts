/**
 * The CSS variables a page is meant to set on a component, with what each does. They are authored
 * in a component's `<name>.meta.json` under `settableVariables`, because a stylesheet cannot say
 * them: the generated `variables` artifact lists only what a stylesheet declares, never a variable
 * it reads with a fallback and leaves to the page (`--cinder-data-list-inline-inset`). The manifest
 * carries them, so `get_component` tells an agent which knob aligns what, and why.
 *
 * Only a variable a page sets belongs here. Internal state and a variable a script sets (a hue, an
 * index, a progress, a column count) are never listed. A listed name is a promise that the
 * component's own stylesheet reads it, so the reader fails a name no `var()` in the component's
 * directory mentions.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const VARIABLE_NAME_PATTERN = '^--cinder-[a-z0-9]+(-[a-z0-9]+)*$';
const VARIABLE_NAME = new RegExp(VARIABLE_NAME_PATTERN);
const VARIABLE_DESCRIPTION_MAX_LENGTH = 280;
const VARIABLE_FIELDS = new Set(['name', 'description']);

/** One variable a page is meant to set: its custom property and what it does. */
export type SettableVariable = {
  /** The custom property, such as `--cinder-data-list-inline-inset`. */
  name: string;
  /** What the component does with it, and what setting it changes. */
  description: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The JSON Schema of the list, which a component's metadata and the manifest state alike. */
export function settableVariablesSchema(): Record<string, unknown> {
  return {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description'],
      properties: {
        name: {
          type: 'string',
          pattern: VARIABLE_NAME_PATTERN,
          description: 'The custom property, such as --cinder-data-list-inline-inset.',
        },
        description: {
          type: 'string',
          minLength: 1,
          maxLength: VARIABLE_DESCRIPTION_MAX_LENGTH,
          description: 'What the component does with it, and what setting it changes.',
        },
      },
    },
  };
}

/** Validate the list with the rules its JSON Schema states, plus: no name twice. */
export function parseSettableVariables(value: unknown, field: string): SettableVariable[] | string {
  if (!Array.isArray(value) || value.length === 0) return `${field} must be a non-empty array`;
  const variables: SettableVariable[] = [];
  for (const [index, entry] of value.entries()) {
    const where = `${field}[${index}]`;
    if (!isRecord(entry)) return `${where} must be an object`;
    const unknown = Object.keys(entry).filter((key) => !VARIABLE_FIELDS.has(key));
    if (unknown.length > 0) return `${where} has unknown field(s): ${unknown.join(', ')}`;
    const { name, description } = entry;
    if (typeof name !== 'string' || !VARIABLE_NAME.test(name)) {
      return `${where}.name ${JSON.stringify(name)} must be a custom property such as --cinder-data-list-inline-inset`;
    }
    if (typeof description !== 'string' || description.trim() === '') {
      return `${where}.description must be non-empty`;
    }
    if (description.length > VARIABLE_DESCRIPTION_MAX_LENGTH) {
      return `${where}.description exceeds ${VARIABLE_DESCRIPTION_MAX_LENGTH} characters (got ${description.length})`;
    }
    if (variables.some((existing) => existing.name === name)) {
      return `${where}.name ${name} is listed twice`;
    }
    variables.push({ name, description });
  }
  return variables;
}

/** Whether `source` reads `name` through `var()`. A mention in a comment or a declaration is not a read. */
function readsVariable(source: string, name: string): boolean {
  return new RegExp(String.raw`var\(\s*${name}(?![a-z0-9-])`).test(source);
}

/**
 * The listed variables the component's own stylesheets never read, as messages. A component's
 * stylesheets are the `.css` files beside its `<name>.svelte`.
 */
export function unreadSettableVariables(
  variables: readonly SettableVariable[],
  directory: string,
): string[] {
  const sources = readdirSync(directory)
    .filter((file) => file.endsWith('.css'))
    .map((file) => readFileSync(join(directory, file), 'utf8'));
  return variables
    .filter(({ name }) => !sources.some((source) => readsVariable(source, name)))
    .map(
      ({ name }) =>
        `settableVariables lists ${name}, which no stylesheet beside the component reads with var(); list only a variable the component reads`,
    );
}
