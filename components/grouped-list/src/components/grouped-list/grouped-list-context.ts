/**
 * What a GroupedList tells its rows. In a `widest` time column a time-led row places its lead
 * beside its content rather than inside it, so the list's grid can size one column for every lead.
 */
export type GroupedListContext = { readonly widestTimeColumn: boolean };

export const GROUPED_LIST_CONTEXT = Symbol('cinder-grouped-list');
