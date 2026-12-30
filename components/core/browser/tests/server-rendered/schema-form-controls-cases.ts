/**
 * The forms of `unhydrated-schema-form-controls.playwright.ts` (COR-3672): one per control a
 * `SchemaForm` draws, so each can be answered before the script, reloaded and gone back to on its
 * own. The fixture draws them and the spec reads them.
 */

import type { SchemaFormFieldKind } from '../../../../schema-form/src/components/schema-form/schema-form-model.ts';

export type ControlCase = {
  /** The form's id. */
  id: string;
  kind: SchemaFormFieldKind;
  /** The one property's schema. */
  property: Record<string, unknown>;
  /** The property's name, `v` unless the name says what the property is. */
  key?: string;
  value: unknown;
  variant?: 'default' | 'input' | 'setting-rows';
};

const durations = { type: 'integer' } as const;

export const CONTROL_CASES = [
  { id: 'text', kind: 'string', property: { type: 'string' }, value: 'seed' },
  { id: 'lines', kind: 'string', property: { type: 'string' }, value: 'line one\nline two' },
  {
    id: 'password',
    kind: 'string',
    property: { type: 'string', writeOnly: true },
    value: 'seed',
  },
  {
    id: 'date',
    kind: 'string',
    property: { type: 'string', format: 'date' },
    value: '2026-01-02',
  },
  { id: 'number', kind: 'number', property: { type: 'number' }, value: 1.5 },
  { id: 'integer', kind: 'integer', property: { type: 'integer' }, value: 1 },
  { id: 'duration', kind: 'integer', property: durations, key: 'timeoutMs', value: 60_000 },
  { id: 'duration-unit', kind: 'integer', property: durations, key: 'timeoutMs', value: 60_000 },
  { id: 'duration-seconds', kind: 'integer', property: durations, key: 'timeoutMs', value: 30_000 },
  { id: 'checkbox', kind: 'boolean', property: { type: 'boolean' }, value: false },
  { id: 'switch', kind: 'boolean', property: { type: 'boolean' }, value: true, variant: 'input' },
  { id: 'tri-state', kind: 'boolean', property: { type: ['boolean', 'null'] }, value: null },
  {
    id: 'enum',
    kind: 'enum',
    property: { type: 'string', enum: ['small', 'medium', 'large'] },
    value: 'small',
  },
  {
    id: 'chips',
    kind: 'enumArray',
    property: { type: 'array', items: { type: 'string', enum: ['a', 'b', 'c'] } },
    value: ['a'],
  },
  {
    id: 'tags',
    kind: 'tags',
    property: { type: 'array', items: { type: 'string' } },
    value: ['one'],
  },
  {
    id: 'tags-row',
    kind: 'tags',
    property: { type: 'array', items: { type: 'string' } },
    value: ['one'],
    variant: 'setting-rows',
  },
  {
    id: 'record',
    kind: 'record',
    property: { type: 'object', additionalProperties: { type: 'string' } },
    value: { k: 'old' },
  },
  {
    id: 'choice',
    kind: 'choice',
    property: {
      anyOf: [
        { const: 'forever' },
        { type: 'object', properties: { days: { type: 'integer' } }, required: ['days'] },
      ],
    },
    value: { days: 1 },
  },
  {
    id: 'array',
    kind: 'array',
    property: {
      type: 'array',
      items: { type: 'object', properties: { n: { type: 'string' } } },
    },
    value: [{ n: 'seed' }],
  },
  {
    id: 'object',
    kind: 'object',
    property: { type: 'object', properties: { n: { type: 'string' } } },
    value: { n: 'seed' },
  },
  { id: 'json', kind: 'json', property: {}, value: { a: 0 } },
  { id: 'secret', kind: 'secret', property: { type: 'string', secret: true }, value: undefined },
] as const satisfies readonly ControlCase[];

/** Fields served with nothing in them, drawn after the rest and left out of the loops over them. */
export const EMPTY_CASES: readonly ControlCase[] = [
  {
    id: 'date-empty',
    kind: 'string',
    property: { type: 'string', format: 'date' },
    value: undefined,
  },
  {
    id: 'duration-empty',
    kind: 'integer',
    property: durations,
    key: 'timeoutMs',
    value: undefined,
  },
];

/** Served dates outside a plain field: in a setting row and in a list. */
export const DATE_CASES: readonly ControlCase[] = [
  {
    id: 'date-row',
    kind: 'string',
    property: { type: 'string', format: 'date' },
    value: '2026-01-02',
    variant: 'setting-rows',
  },
  {
    id: 'date-list',
    kind: 'array',
    property: {
      type: 'array',
      items: { type: 'object', properties: { day: { type: 'string', format: 'date' } } },
    },
    value: [{ day: '2026-01-02' }],
  },
];

export type ControlCaseId = (typeof CONTROL_CASES)[number]['id'];

export function formSchema(entry: ControlCase): Record<string, unknown> {
  return { type: 'object', properties: { [entry.key ?? 'v']: entry.property } };
}

export function formValue(entry: ControlCase): Record<string, unknown> {
  if (entry.id === 'secret') return { v: { $secret: 'token' } };
  if (entry.value === undefined) return {};
  return { [entry.key ?? 'v']: entry.value };
}
