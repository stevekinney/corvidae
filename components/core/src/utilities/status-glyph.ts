import CircleCheck from '@lucide/svelte/icons/circle-check';
import Info from '@lucide/svelte/icons/info';
import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

/**
 * The glyph a status surface draws by default for its variant, so that severity reaches a reader
 * through a shape as well as a tint (WCAG 1.4.1). Info is a circle with an `i`, success a check,
 * warning a triangle and danger an octagon: four silhouettes that stay apart without colour.
 * Neutral has no glyph of its own, because a neutral note carries no severity to signal.
 */
export function statusGlyph(variant: string) {
  switch (variant) {
    case 'info':
      return Info;
    case 'success':
      return CircleCheck;
    case 'warning':
      return TriangleAlert;
    case 'danger':
    case 'error':
      return OctagonAlert;
    default:
      return undefined;
  }
}
