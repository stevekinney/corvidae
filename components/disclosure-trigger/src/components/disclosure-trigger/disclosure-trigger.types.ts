import type { Snippet } from 'svelte';
import type { HTMLAttributes, HTMLButtonAttributes } from 'svelte/elements';

type DisclosureTriggerSharedProps = {
  /** Visible trigger contents. */
  children: Snippet;
  /** Additional trigger classes. */
  class?: string | undefined;
};

/** The bare button, for a trigger whose region the host draws elsewhere. It needs a script. */
type DisclosureTriggerButtonProps = Omit<
  HTMLButtonAttributes,
  'class' | 'children' | 'type' | 'aria-expanded' | 'aria-controls'
> &
  DisclosureTriggerSharedProps & {
    /** Whether the controlled region is open. */
    open: boolean;
    /** The controlled region id. */
    controls?: string | undefined;
    /** Without a region the component draws the bare button. */
    region?: never;
  };

/** Attributes only a button has, which a `<summary>` cannot take. */
type ButtonOnlyAttribute =
  | 'command'
  | 'commandfor'
  | 'disabled'
  | 'form'
  | 'formaction'
  | 'formenctype'
  | 'formmethod'
  | 'formnovalidate'
  | 'formtarget'
  | 'name'
  | 'popovertarget'
  | 'popovertargetaction'
  | 'type'
  | 'value';

/** A `<details>` that opens with no script. Every other attribute goes on its `<summary>`. */
type DisclosureTriggerRegionProps = Omit<
  HTMLAttributes<HTMLElement>,
  'class' | 'children' | 'aria-expanded' | 'aria-controls'
> &
  DisclosureTriggerSharedProps & {
    [Attribute in ButtonOnlyAttribute]?: never;
  } & {
    /** The region the trigger opens, drawn directly after it. */
    region: Snippet;
    /** Whether the region is open. Bindable. */
    open?: boolean | undefined;
    /** The `<details>` names its own region. */
    controls?: never;
  };

/** Props for the shared compact trigger that opens a related region. */
export type DisclosureTriggerProps = DisclosureTriggerButtonProps | DisclosureTriggerRegionProps;
