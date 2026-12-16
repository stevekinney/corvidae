/**
 * The foundation workspace's root entry: its public hooks, which Cinder re-exports from its own
 * root. Every other module is imported by subpath (`@lostgradient/foundation/utilities/focus.ts`)
 * and every stylesheet by its file name (`@lostgradient/foundation/foundation.css`).
 */
export { useAnnouncer } from './utilities/use-announcer.svelte.ts';
export type { Announcer, AnnouncerOptions } from './utilities/use-announcer.types.ts';
export { useGuidance } from './utilities/use-guidance.ts';
export type { GuidanceApi, GuidanceClaim, GuidanceStorage } from './utilities/use-guidance.ts';
export { useHistory } from './utilities/use-history.svelte.ts';
export type {
  UseHistory,
  UseHistoryCommitOptions,
  UseHistoryEntry,
  UseHistoryEntryMetadata,
  UseHistoryOptions,
  UseHistorySnapshot,
} from './utilities/use-history.types.ts';
export { useIntersection } from './utilities/use-intersection.svelte.ts';
export { useModal } from './utilities/use-modal.ts';
export { useMutationObserver } from './utilities/use-mutation-observer.svelte.ts';
export {
  applyReducedMotionPreference,
  resolveReducedMotion,
  useReducedMotion,
} from './utilities/use-reduced-motion.svelte.ts';
export type {
  ReducedMotionPreference,
  UseReducedMotion,
} from './utilities/use-reduced-motion.types.ts';
export { useResizeObserver } from './utilities/use-resize-observer.svelte.ts';
export { useToast } from './utilities/use-toast.ts';
