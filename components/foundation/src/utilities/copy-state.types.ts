export interface CopyState<TKey extends string = string> {
  /** The key of the item currently in the confirmed state, or null if none. */
  readonly copiedKey: TKey | null;
  /**
   * Copy `text` to the clipboard and set the confirmed state for `key`.
   * Returns true if the copy succeeded.
   */
  trigger(key: TKey, text: string): Promise<boolean>;
  /** Cancel any pending reset timer and clear the confirmed state immediately. */
  reset(): void;
  /**
   * Cancel any pending timer. Call from `onDestroy` or an `$effect` cleanup to
   * prevent the reset callback from firing against a destroyed component.
   */
  destroy(): void;
}
