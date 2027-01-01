/**
 * The forms of `unhydrated-lists.svelte`, one drawn `Select` or `Combobox` picker each. The spec
 * and the fixture read them from here, so a case is written once.
 */

export type ListComponent = 'select' | 'combobox';

export type ListCase = {
  /** The field's id. Its form is `<id>-form`, its button "Send <id>". */
  id: string;
  component: ListComponent;
  /** What the server is given. */
  value: string;
  /** How many options there are; "Option 2" is always disabled. */
  count?: number;
  placeholder?: string;
  maxVisibleOptions?: number;
  selectedIndicator?: 'start' | 'end';
  readonly?: boolean;
  disabled?: boolean;
  loading?: boolean;
  footer?: boolean;
  /** Puts the field outside its form, which it names with `form`. */
  outside?: boolean;
  /** What `onValueChangeRequest` answers: the value it is given back, or another. */
  answer?: 'refuse' | 'replace';
  /** Puts the field inside a `<label>`, with its options under a heading. */
  wrapped?: boolean;
  /** Its options failed to load, and "Try again" asks for them again. */
  failed?: boolean;
};

/** The values no option can be chosen for by default, and one that an option holds. */
export const KINDS = ['empty', 'unlisted', 'disabled', 'listed'] as const;

const VALUES = { empty: '', unlisted: 'gone', disabled: 'option-2', listed: 'option-3' } as const;

const byKind: ListCase[] = (['select', 'combobox'] as const).flatMap((component) =>
  KINDS.map((kind) => ({
    id: `${component}-${kind}`,
    component,
    value: VALUES[kind],
    placeholder: 'Pick an option',
  })),
);

export const CASES: ListCase[] = [
  ...byKind,
  // The value's option is there, but beyond the ones a picker lists.
  {
    id: 'combobox-past',
    component: 'combobox',
    value: 'option-5',
    maxVisibleOptions: 4,
    placeholder: 'Pick an option',
  },
  { id: 'combobox-start', component: 'combobox', value: 'option-3', selectedIndicator: 'start' },
  { id: 'select-unnamed', component: 'select', value: '' },
  { id: 'combobox-unnamed', component: 'combobox', value: '' },
  { id: 'select-plain', component: 'select', value: '' },
  { id: 'combobox-plain', component: 'combobox', value: '' },
  { id: 'select-footer', component: 'select', value: 'option-1', footer: true },
  { id: 'combobox-footer', component: 'combobox', value: 'option-1', footer: true },
  { id: 'select-outside', component: 'select', value: 'option-1', outside: true },
  { id: 'select-readonly', component: 'select', value: 'option-3', readonly: true },
  { id: 'select-off', component: 'select', value: 'option-3', disabled: true },
  { id: 'combobox-off', component: 'combobox', value: 'option-3', disabled: true },
  { id: 'combobox-loading', component: 'combobox', value: 'option-3', loading: true },
  { id: 'select-refuse', component: 'select', value: 'option-1', answer: 'refuse' },
  { id: 'select-replace', component: 'select', value: 'option-1', answer: 'replace' },
  { id: 'combobox-failed', component: 'combobox', value: 'option-1', failed: true },
  ...(['select', 'combobox'] as const).flatMap((component) =>
    ['wrapped', 'wrapped-unnamed'].map((kind) => ({
      id: `${component}-${kind}`,
      component,
      value: 'option-1',
      footer: true,
      wrapped: true,
    })),
  ),
];
