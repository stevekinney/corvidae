import type { Component, Snippet } from 'svelte';
declare const ApiKeySettings: Component<{
  showHeading?: boolean;
  /** The host page's own icon for the no-keys state, drawn in the empty state's disc. */
  emptyIcon?: Snippet;
}>;
export default ApiKeySettings;
