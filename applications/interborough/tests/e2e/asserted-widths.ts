import { designReviewCaptureDirectory } from '../../scripts/environment-configuration.ts';

/**
 * The widths a spec asserts at.
 *
 * `responsive.spec.ts` owns layout at every supported width: it opens every route at 375, 768 and
 * 1280 pixels and checks that nothing overflows or clips. Every other spec asserts its own
 * behaviour once, at the desktop width, rather than repeating each assertion at every width the
 * layout spec already covers. A spec whose page behaves differently on a phone (a different
 * control, a different route, touch input) passes `phone: true` and also asserts at one phone
 * width, because that behaviour exists at no other width.
 *
 * A design-review capture (`scripts/design-review-capture.ts`) still gets every width the spec
 * lists, so it has a screenshot at each, and every test title a viewport witness names exists while
 * capturing.
 */
export const DESKTOP_WIDTH = 1280;
export const PHONE_WIDTH = 375;
/** Below this, a width is a phone width (the shell's own phone breakpoint is 640 pixels). */
const PHONE_BELOW = 640;

export interface AssertedWidthOptions {
  /** Also assert at one phone width, because the page behaves differently there. */
  readonly phone?: boolean;
}

/** The entries of `sizes` an ordinary run asserts at; every entry while a capture runs. */
export function assertedSizes<Size>(
  sizes: readonly Size[],
  widthOf: (size: Size) => number,
  options: AssertedWidthOptions = {},
  captureDirectory: string | undefined = designReviewCaptureDirectory(),
): readonly Size[] {
  if (captureDirectory !== undefined || sizes.length <= 1) return sizes;
  const widths = sizes.map(widthOf);
  const desktop = widths.includes(DESKTOP_WIDTH) ? DESKTOP_WIDTH : Math.max(...widths);
  const phoneWidths = widths.filter((width) => width < PHONE_BELOW);
  const phone =
    options.phone !== true || phoneWidths.length === 0
      ? undefined
      : phoneWidths.includes(PHONE_WIDTH)
        ? PHONE_WIDTH
        : Math.max(...phoneWidths);
  // Every entry at a kept width stays, so two entries that differ only by theme both run.
  return sizes.filter((size) => {
    const width = widthOf(size);
    return width === desktop || width === phone;
  });
}

/** The widths of `widths` an ordinary run asserts at; every width while a capture runs. */
export function assertedWidths<const Width extends number>(
  widths: readonly Width[],
  options: AssertedWidthOptions = {},
  captureDirectory: string | undefined = designReviewCaptureDirectory(),
): readonly Width[] {
  return assertedSizes(widths, (width) => width, options, captureDirectory);
}

/** The viewports of `viewports` an ordinary run asserts at; every viewport while a capture runs. */
export function assertedViewports<const Viewport extends { readonly width: number }>(
  viewports: readonly Viewport[],
  options: AssertedWidthOptions = {},
  captureDirectory: string | undefined = designReviewCaptureDirectory(),
): readonly Viewport[] {
  return assertedSizes(viewports, (viewport) => viewport.width, options, captureDirectory);
}
