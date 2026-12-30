import { createContext } from 'svelte';

import type { DropdownContext } from './dropdown.types.ts';

export type { DropdownContext };

/** The context with what only `Dropdown` and its `Menu` share, kept out of the exported type. */
type ProvidedDropdownContext = DropdownContext & {
  /**
   * Set until a script takes over the menu the server drew, to the `sheetBelow` width (`''` when
   * it never docks). The menu carries it, and the stylesheet places a served menu by it.
   */
  readonly servedSheetBelow?: string | undefined;
};

const [getDropdownContextStrict, setDropdownContext] = createContext<ProvidedDropdownContext>();
export { setDropdownContext };
export const getDropdownContext = getDropdownContextStrict;

const [getDropdownRegisterStrict, setDropdownRegister] =
  createContext<(element: HTMLElement | null) => void>();
export { setDropdownRegister };
export const getDropdownRegister = getDropdownRegisterStrict;

const [getDropdownRegisterTriggerStrict, setDropdownRegisterTrigger] =
  createContext<(element: HTMLElement | null) => void>();
export { setDropdownRegisterTrigger };
export const getDropdownRegisterTrigger = getDropdownRegisterTriggerStrict;

const [getDropdownSetOpenStrict, setDropdownSetOpen] = createContext<(nextOpen: boolean) => void>();
export { setDropdownSetOpen };
export const getDropdownSetOpen = getDropdownSetOpenStrict;

/**
 * Whether the browser is showing this popover: a person can open a served menu before the script
 * starts. `:popover-open` is not a selector where there are no popovers, so it throws there.
 */
export function isPopoverOpen(element: Element): boolean {
  try {
    return element.matches(':popover-open');
  } catch {
    return false;
  }
}
