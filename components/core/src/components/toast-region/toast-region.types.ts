import type { Snippet } from 'svelte';

import type {
  ToastApi,
  ToastItem,
  ToastOptions,
  ToastPosition,
  ToastVariant,
} from '@lostgradient/foundation/_internal/toast-context.ts';

export type { ToastApi, ToastItem, ToastOptions, ToastPosition, ToastVariant };

/** Props for the ToastRegion component. */
export type ToastRegionProps = {
  /**
   * Maximum simultaneous toasts in each region; the oldest closes when another opens. Default 3,
   * so a burst of toasts never fills a phone's screen.
   */
  maxStack?: number;
  /** Default auto-dismiss duration in ms. Default 5000. Set to 0 for sticky. */
  defaultDuration?: number;
  /** Viewport anchor for both live-region channels. Default `bottom-right`. */
  position?: ToastPosition;
  /** Additional class names merged with `.cinder-toast-region`. */
  class?: string;
  /**
   * Optional children. When provided, the region wraps them so descendants
   * can call `useToast()` and read the region's context. Most apps mount
   * `<ToastRegion>` as a self-closing tag at the root of their layout and
   * leave this empty — but some patterns (modal-scoped regions, tests)
   * benefit from explicit child composition.
   */
  children?: Snippet;
};
