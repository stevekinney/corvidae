import type { HTMLAttributes } from 'svelte/elements';

/**
 * @schemaObject
 */
export type TransferListItem = {
  /** Unique stable item identifier stored in `value`. */
  id: string;
  /** Visible option label. */
  label: string;
  /** A short line under the label, such as why a disabled item cannot be chosen. */
  description?: string;
  /** Prevents selecting or transferring the item from the available list. Already-selected disabled items remain removable. */
  disabled?: boolean;
};

/** Props for the TransferList component. */
export type TransferListProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children' | 'class' | 'onchange'
> & {
  /** Full item pool. Item IDs must be unique; duplicate IDs after the first are ignored. The component never mutates this array. */
  items: TransferListItem[];
  /** Unique IDs currently selected in the list. Supports `bind:value`. Unknown IDs are ignored and dropped on the next update. */
  value?: string[];
  /**
   * Accessible and visible label for the one list drawn. The component has a single list, so it
   * has a single label; the announcement after a change reads "Read selected. 1 item selected."
   * @default "Available"
   */
  label?: string;
  /** Called with the next selected value after an option is toggled. */
  onValueChange?: (value: string[]) => void;
  /** Custom class merged with `.cinder-transfer-list`. */
  class?: string;
};

/** Schema-facing props for TransferList. */
export interface TransferListSchemaProps {
  /** Full item pool. Item IDs must be unique; duplicate IDs after the first are ignored. The component never mutates this array. */
  items: TransferListItem[];
  /** Unique IDs currently selected in the list. Supports `bind:value`. Unknown IDs are ignored and dropped on the next update. */
  value?: string[];
  /**
   * Accessible and visible label for the one list drawn. The component has a single list, so it
   * has a single label; the announcement after a change reads "Read selected. 1 item selected."
   * @default "Available"
   */
  label?: string;
  /** Custom class merged with `.cinder-transfer-list`. */
  class?: string;
}
