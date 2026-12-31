import type { Attachment } from 'svelte/attachments';

export type UseDragScrollOptions = {
  /**
   * Getter for whether the drag engine may attach. Defaults to `() => true`.
   * Callers gate this on a fine-pointer media query and
   * `prefers-reduced-motion` — momentum and rubber-band are exactly the
   * inertial motion that preference is about.
   */
  enabled?: () => boolean;
  /**
   * Where there are places to rest. `'mandatory'` (default): a released drag goes to the place
   * nearest to where it was let go, and at least one on. `'proximity'`: it coasts on by its speed,
   * and rests on a place only when it would stop within a third of the snapport of one.
   */
  snapMode?: 'mandatory' | 'proximity';
  /**
   * Called as a mouse press takes hold of the scroller. Returns the position the caller was
   * scrolling to, so a press that never becomes a drag goes on there, or `null` when it was not.
   */
  onPress?: () => number | null;
  /**
   * Called as the scroller is let go and sets off for one of its places, with that place. A press or
   * `stop` may still end the way there.
   */
  onLand?: (place: number) => void;
  /** Called in the frame that moves the scroller, before it is painted. */
  onMove?: () => void;
  /** Called once the virtual scroll position settles after a released drag. */
  onSettle?: () => void;
};

export type DragScrollAttachment = Attachment<HTMLElement> & {
  /**
   * Ends a drag or the glide after one where it is, for a caller that has just started a scroll of
   * its own. A button still held does nothing more until it is released.
   */
  stop: () => void;
};
