/** Shared favicon, pre-paint theme and code palette for playground documents. */

/**
 * Favicon: the i of the Cinder wordmark, with its cyan dot, on the brand's near-black. Drawn
 * from plain shapes and inlined as an SVG data URI, so a page and every preview frame load it
 * with no request and no font.
 */
export const FAVICON_HREF =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="7" fill="#070808"/>' +
      '<rect x="13" y="13.5" width="6" height="12.5" fill="#fff"/>' +
      '<circle cx="16" cy="8" r="3.75" fill="#58cef8"/>' +
      '</svg>',
  );

/**
 * Inline script body that applies the persisted theme override to `:root`
 * before any stylesheet or bundle runs. Same source of truth for both the shell
 * scaffold and the iframe page (`renderComponentPage`) so the localStorage key,
 * the try/catch policy, and the validation rules stay in sync. If you change the
 * theme storage key, change `THEME_STORAGE_KEY` in `shell-app/theme-storage.ts`
 * to match.
 *
 * The only persisted/shareable values are explicit overrides — `light` or
 * `dark`. With no override the playground follows the browser's
 * `prefers-color-scheme`: the inline `color-scheme` is left unset so the base
 * `color-scheme: light dark` declaration governs, and `data-cinder-theme` is
 * seeded with the resolved preference so the authoritative CSS signal still
 * reflects the theme actually in effect.
 */
export const PRE_PAINT_THEME_SCRIPT = `
      (function () {
        var override = null;
        // URL wins over localStorage — a shareable ?theme=dark link must
        // paint dark even if this browser's stored preference differs.
        try {
          var urlTheme = new URLSearchParams(window.location.search).get('theme');
          if (urlTheme === 'light' || urlTheme === 'dark') {
            override = urlTheme;
          } else {
            var stored = localStorage.getItem('cinder-playground-theme');
            if (stored === 'light' || stored === 'dark') override = stored;
          }
        } catch (e) { /* ignore — localStorage unavailable in private mode etc. */ }
        if (override) {
          // Explicit override wins over the OS setting.
          // data-theme is the switch Cinder's built tokens honor; color-scheme alone is not.
          document.documentElement.style.colorScheme = override;
          document.documentElement.dataset.theme = override;
          document.documentElement.dataset.cinderTheme = override;
        } else {
          // No override: follow the browser. Leave color-scheme to the base
          // 'color-scheme: light dark' declaration and seed data-cinder-theme
          // with the resolved prefers-color-scheme so CSS reads the live theme.
          delete document.documentElement.dataset.theme;
          var prefersDark =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-color-scheme: dark)').matches;
          document.documentElement.dataset.cinderTheme = prefersDark ? 'dark' : 'light';
        }
      })();
    `;

/**
 * CSS custom properties consumed by the `depict` Shiki theme.
 *
 * `CSS_VARIABLE_THEME` in `@lostgradient/markdown/rendering/highlighter` maps
 * every TextMate scope to a bare `var(--syntax-*)` reference (plus
 * `var(--surface-inset)` / `var(--text)` for the editor chrome). Those names
 * are NOT Cinder tokens — Cinder namespaces everything under `--cinder-*` —
 * so until they are declared somewhere, every highlighted token resolves to
 * `unset`, inherits the surrounding prose color, and the fence renders as if
 * it were never highlighted at all.
 *
 * This block is the declaration site. Each name is aliased to a real Cinder
 * token so the palette follows the active light/dark theme for free (the
 * tokens are `light-dark()` pairs) and no raw color is authored here.
 *
 * Declared in the shell's inline `<style>` rather than a component's scoped
 * CSS because the fences are injected as raw HTML (`{@html}`) from the
 * markdown pipeline: Svelte's style scoper never sees those elements, so a
 * scoped rule would not apply to them.
 */
export const DEPICT_THEME_VARIABLES = `      /* Palette for the \`depict\` Shiki theme — see DEPICT_THEME_VARIABLES. */
      :root {
        /* Editor chrome (theme \`colors\`). */
        --surface-inset: var(--cinder-surface-inset);
        --text: var(--cinder-text-default);

        /* Token scopes (theme \`tokenColors\`). Hues are borrowed from the
           status/accent token families so the palette stays inside the
           design system and re-themes with it. */
        --syntax-comment: var(--cinder-text-subtle);
        --syntax-string: var(--cinder-status-success-text);
        --syntax-keyword: var(--cinder-accent-text);
        --syntax-function: var(--cinder-status-info-text);
        --syntax-variable: var(--cinder-text-default);
        --syntax-type: var(--cinder-status-info-text);
        --syntax-number: var(--cinder-status-warning-text);
        --syntax-operator: var(--cinder-text-subtle);
        --syntax-constant: var(--cinder-status-warning-text);
        --syntax-property: var(--cinder-text-muted);
        --syntax-tag: var(--cinder-status-danger-text);
        --syntax-attribute: var(--cinder-status-warning-text);
        --syntax-regex: var(--cinder-status-danger-text);
        --syntax-inserted: var(--cinder-status-success-text);
        --syntax-deleted: var(--cinder-status-danger-text);
      }`;

/** Escape a string for safe use in HTML text content and attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
