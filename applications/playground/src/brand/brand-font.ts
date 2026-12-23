/** The brand typeface, for the wordmark and page titles. Previews never read it. */

/** Where the documentation serves the font; the static export writes the same path. */
export const BRAND_FONT_PATH = '/fonts/schibsted-grotesk.woff2';

/**
 * Declares the face and the one custom property that names it. The property is the playground's
 * own, never a `--cinder-*` token, so no component in a preview can pick it up.
 */
export const BRAND_FONT_STYLE = `<style>
@font-face {
  font-family: 'Schibsted Grotesk Variable';
  font-style: normal;
  font-weight: 400 900;
  font-display: swap;
  src: url('${BRAND_FONT_PATH}') format('woff2');
}
:root {
  --playground-font-brand: 'Schibsted Grotesk Variable', var(--cinder-font-sans);
}
</style>`;
