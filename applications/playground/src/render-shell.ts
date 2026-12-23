/** Shared metadata, favicon, and pre-paint theme for playground documents. */
import { readEnvironmentConfiguration } from './environment-configuration.ts';
import { humanizeComponentName } from './shell-app/humanize.ts';

const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

const SITE_NAME = 'Cinder';
const SOCIAL_IMAGE_PATH = '/social.png';
const SOCIAL_IMAGE_WIDTH = 1200;
const SOCIAL_IMAGE_HEIGHT = 630;
const SOCIAL_IMAGE_ALT =
  'Cinder: components for product interfaces, beside a switch, button, checkbox and slider';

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
 * Escape a string value so it's safe to embed inside the body of a
 * `<script type="application/json">` tag. JSON.stringify alone is not enough
 * because the resulting string may contain literal `</script>` substrings (if
 * a value embedded a tag close) or U+2028/U+2029 (which are valid in JSON but
 * have terminated script bodies in some historical parsers). Replacing these
 * with `\uXXXX` escapes keeps the payload valid JSON AND safe inside a script
 * tag.
 *
 * Exported so the same escaping policy can be verified by unit tests.
 */
function jsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll(LINE_SEPARATOR, '\\u2028')
    .replaceAll(PARAGRAPH_SEPARATOR, '\\u2029');
}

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
 *
 * Exported so `render-shell.test.ts` can cross-check the declared names
 * against the ones `CSS_VARIABLE_THEME` actually references.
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

export type DocumentationPageMetadata = {
  canonicalPath: string;
  title: string;
  description: string;
  componentName?: string;
  /** The page's own name in its breadcrumb, when it is not the component's. */
  breadcrumbName?: string;
};

/** The guide: everything the landing page is too short to say. */
export const GUIDE_PAGE_METADATA: DocumentationPageMetadata = {
  canonicalPath: '/guide',
  title: 'Guide — Cinder',
  description:
    'How to install Cinder, load its styles, import components and theme them in a Svelte 5 application.',
  componentName: 'Cinder',
  breadcrumbName: 'Guide',
};

/** How to connect a coding agent to the MCP server the site's Worker serves at `/mcp`. */
export const MCP_SERVER_PAGE_METADATA: DocumentationPageMetadata = {
  canonicalPath: '/mcp-server',
  title: 'MCP server — Cinder',
  description:
    'Connect Claude Code, Codex, Cursor or VS Code to the Cinder MCP server, so your coding agent can look up components, guidance and design tokens.',
  componentName: 'Cinder',
  breadcrumbName: 'MCP server',
};

/**
 * The one metadata source for visible document titles, canonical links, social
 * cards, and structured data. Keeping the canonical path here prevents static
 * export, the component route, and the landing route from inventing subtly
 * different URL shapes.
 */
export function documentationPageMetadata(componentName: string | null): DocumentationPageMetadata {
  if (componentName === null) {
    return {
      canonicalPath: '/',
      title: 'Cinder — Svelte 5 component library',
      description:
        'Interactive component documentation for Cinder, an accessible and SSR-safe Svelte 5 component library.',
    };
  }

  const humanName = humanizeComponentName(componentName);
  return {
    canonicalPath: `/page/${encodeURIComponent(componentName)}`,
    title: `${humanName} — Cinder component documentation`,
    description: `${humanName} component documentation for Cinder, including live examples and a complete props reference.`,
    componentName: humanName,
  };
}

function normalizedBaseUrl(
  baseUrl = readEnvironmentConfiguration().playgroundBaseUrl ?? '',
): string {
  return baseUrl.replace(/\/+$/, '');
}

function absoluteDocumentationUrl(baseUrl: string, path: string): string {
  return `${normalizedBaseUrl(baseUrl)}${path}`;
}

export function documentationMetadataTags(
  metadata: DocumentationPageMetadata,
  baseUrl = readEnvironmentConfiguration().playgroundBaseUrl ?? '',
): string {
  const normalized = normalizedBaseUrl(baseUrl);
  const canonicalUrl = normalized
    ? absoluteDocumentationUrl(normalized, metadata.canonicalPath)
    : '';
  const imageUrl = normalized ? absoluteDocumentationUrl(normalized, SOCIAL_IMAGE_PATH) : '';
  const title = escapeHtml(metadata.title);
  const description = escapeHtml(metadata.description);

  return [
    `<meta name="description" content="${description}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    canonicalUrl ? `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />` : '',
    imageUrl ? `<meta property="og:image" content="${escapeHtml(imageUrl)}" />` : '',
    imageUrl ? '<meta property="og:image:type" content="image/png" />' : '',
    imageUrl ? `<meta property="og:image:width" content="${SOCIAL_IMAGE_WIDTH}" />` : '',
    imageUrl ? `<meta property="og:image:height" content="${SOCIAL_IMAGE_HEIGHT}" />` : '',
    imageUrl ? `<meta property="og:image:alt" content="${SOCIAL_IMAGE_ALT}" />` : '',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    imageUrl ? `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />` : '',
    imageUrl ? `<meta name="twitter:image:alt" content="${SOCIAL_IMAGE_ALT}" />` : '',
    canonicalUrl ? `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />` : '',
  ]
    .filter(Boolean)
    .join('\n    ');
}

export function documentationJsonLd(
  metadata: DocumentationPageMetadata,
  baseUrl = readEnvironmentConfiguration().playgroundBaseUrl ?? '',
): string {
  const normalized = normalizedBaseUrl(baseUrl);
  if (normalized === '') return '';

  const canonicalUrl = absoluteDocumentationUrl(normalized, metadata.canonicalPath);
  const imageUrl = absoluteDocumentationUrl(normalized, SOCIAL_IMAGE_PATH);
  const graph =
    metadata.componentName === undefined
      ? [
          {
            '@type': 'WebSite',
            '@id': `${canonicalUrl}#website`,
            name: SITE_NAME,
            url: canonicalUrl,
            description: metadata.description,
          },
          {
            '@type': 'SoftwareApplication',
            name: SITE_NAME,
            applicationCategory: 'DeveloperApplication',
            operatingSystem: 'Web',
            url: canonicalUrl,
            description: metadata.description,
            image: imageUrl,
          },
        ]
      : [
          {
            '@type': 'TechArticle',
            '@id': `${canonicalUrl}#documentation`,
            headline: metadata.title,
            description: metadata.description,
            url: canonicalUrl,
            mainEntityOfPage: canonicalUrl,
            image: imageUrl,
            about: { '@type': 'SoftwareApplication', name: metadata.componentName },
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: SITE_NAME, item: `${normalized}/` },
              {
                '@type': 'ListItem',
                position: 2,
                name: metadata.breadcrumbName ?? metadata.componentName,
                item: canonicalUrl,
              },
            ],
          },
        ];
  return `<script type="application/ld+json">${jsonForScriptTag({
    '@context': 'https://schema.org',
    '@graph': graph,
  })}</script>`;
}
