/**
 * Components whose examples draw nothing a theme can change: no styles of their own, and a
 * default render that is only a trigger button, plain text or an empty box (Portal, Focus Trap).
 * Choosing one in the preview showed nothing to judge a theme by, so the picker leaves them out
 * (owner decision, 2026-12-17). Components that compose themed surfaces, such as Access Gate's
 * lock panel or Stale Region's banner, stay.
 */
export const DRAWS_NOTHING: ReadonlySet<string> = new Set([
  'aspect-ratio',
  'click-away-listener',
  'context-menu',
  'focus-trap',
  'guidance-region',
  'modal-region',
  'portal',
  'relative-time',
  'skip-link',
  'visually-hidden',
]);
