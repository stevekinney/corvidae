import { createContext } from 'svelte';

import { optionalContext } from '@lostgradient/foundation/_internal/optional-context.ts';

/** Published by `<GridList>` so its items can tell the list that some item is selected. */
export type GridListContext = {
  /**
   * Record that one item is selected. Returns the function that withdraws the record, which the
   * item calls when it is deselected or removed.
   */
  markSelected: () => () => void;
};

const [getGridListContextStrict, setGridListContext, hasGridListContext] =
  createContext<GridListContext>();

export { setGridListContext };

/**
 * Read the nearest enclosing `<GridList>` context, or `undefined` for an item rendered outside
 * one. The item then simply does not report its selection.
 */
export const getGridListContext: () => GridListContext | undefined = optionalContext(
  getGridListContextStrict,
  hasGridListContext,
);
