export type MultiSelectItem<T extends string = string> = {
  /** Submitted/stored identifier. */
  id: T;
  /** Visible option label. */
  label: string;
  /** Optional secondary line shown under the label. */
  description?: string;
  /** Non-selectable option row. */
  disabled?: boolean;
  /**
   * Optional group name. Items that share a name render together under a
   * heading that shows the name and how many of the group's items are listed.
   * Ungrouped items render first, without a heading, and groups follow in order
   * of first appearance. A blank name counts as ungrouped. With
   * `selectionFeedback` set to promote selected items, promotion happens within
   * each group.
   */
  group?: string;
};

export type MultiSelectSelectionFeedback = 'top' | 'fixed' | 'top-after-reopen';

export type MultiSelectDirection = 'down' | 'up';

export type MultiSelectProps<T extends string = string> = {
  /** Unique identifier — required for label association and ARIA wiring. */
  id: string;
  /** Full option set. The sole inference source for T. */
  items: readonly MultiSelectItem<T>[];
  /** Bindable selected IDs. */
  selectedIds?: NoInfer<T>[];
  /** Called with the new IDs when a person changes the selection. Not called when the parent sets `selectedIds` or a form resets. */
  onSelectedIdsChange?: (selectedIds: NoInfer<T>[]) => void;
  /** Native form field name. Emits one hidden input per selected id. */
  name?: string;
  /** Visible label rendered in a `<label>` associated via `for`. */
  label?: string;
  /** Placeholder text when nothing is selected. */
  placeholder?: string;
  /** Helper text displayed below the trigger; wired via aria-describedby. */
  description?: string;
  /** Validation error message; sets aria-invalid="true". */
  error?: string;
  /** Warning text rendered below the control and included in aria-describedby. */
  warning?: string;
  /** Disables the control. Inherited from a wrapping FormField when unset. */
  disabled?: boolean;
  /** Prevents changing selection while still allowing viewing current selections. */
  readonly?: boolean;
  /** Marks the field required and shows the required marker on the label. */
  required?: boolean;
  /** Enables the filter input rendered above the options list. */
  filterable?: boolean;
  /** Custom option filter callback. Defaults to case-insensitive label/description matching. */
  filter?: (item: MultiSelectItem<T>, query: string) => boolean;
  /** Selected-option ordering behavior when the menu is open. */
  selectionFeedback?: MultiSelectSelectionFeedback;
  /** Open direction for the floating panel. */
  direction?: MultiSelectDirection;
  /**
   * Viewport width below which the options panel docks to the bottom edge as
   * a sheet, with the bottom Drawer's geometry, instead of anchoring to the
   * trigger. Filtering, keyboard, and dismissal behave exactly as when
   * anchored. A simple CSS length such as `'640px'`, or `false` to always
   * anchor. Default `'640px'`.
   */
  sheetBelow?: string | false;
  /**
   * Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px,
   * `lg` 40px, the same heights as a Button of that size.
   * @default "md"
   */
  size?: 'sm' | 'md' | 'lg';
  /**
   * `filled` draws the trigger on the inset surface with a 12px radius. Under comfortable density,
   * an unset appearance uses the same filled treatment and a 48px medium control; `outlined`
   * opts out of that density default.
   */
  appearance?: 'outlined' | 'filled';
  /** Additional class names merged with `.cinder-multi-select`. */
  class?: string;
  /** External id(s) composed into aria-describedby. */
  'aria-describedby'?: string;
};
