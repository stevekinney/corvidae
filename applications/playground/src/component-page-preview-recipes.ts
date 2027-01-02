import { previewContentFor } from './component-page-preview-content.ts';

/**
 * Per-component preview scaffolding for the classes of component that no amount
 * of prop seeding can make legible.
 *
 * Three of them:
 *
 *  - LAYOUT primitives (`Container`, `Grid`, `BentoCell`, `Masonry`) render a box
 *    whose entire job is arranging children. With one text run there are no
 *    columns, no tracks, and no gutters to see — and unlike a static example,
 *    placeholder children re-flow live as `columns` / `minItemWidth` / `maxWidth`
 *    change, which is exactly what the reader came to the playground for.
 *  - STYLING primitives (`Surface`) are invisible in isolation: with no reference
 *    surface beside it, a tone is just "the page", and `surface.css` sets no
 *    padding so text sits flush against the border.
 *  - BEHAVIOR-only wrappers (`FocusTrap`, `ClickAwayListener`, `LocaleProvider`,
 *    `Portal`) render their children and nothing else. There is no visual state a
 *    recipe could make legible, so they route to their authored example instead,
 *    which demonstrates the behavior interactively.
 *
 * The markup here is a repo constant, never reader input, which is why it is
 * inserted raw rather than through the escaping path `toMountProps` uses for the
 * editable `children` text control.
 */

/** Scaffolding for one component's live-preview stage. */
export type PreviewRecipe = {
  /**
   * Deterministic props required for a meaningful bare preview but not useful
   * as editable controls. In particular, controls whose contract requires an
   * accessible name receive a domain-specific name here rather than mounting
   * in a warning-producing state.
   */
  props?: Readonly<Record<string, unknown>>;
  /**
   * Raw HTML mounted as the component's `children`, in place of written text.
   * `component-page.svelte` renders it through a compiled snippet so each element
   * remains a direct child of the live component.
   */
  childrenHtml?: string;
  /**
   * Contract-valid Svelte source for the generated copyable snippet's children.
   * It mirrors `childrenHtml` when the component needs structured content.
   */
  snippetChildren?: string;
  /** Import statements for the components `snippetChildren` uses, so the copied code runs. */
  snippetImports?: readonly string[];
  /**
   * Raw HTML rendered as a SIBLING of the component inside the stage, before it.
   * Used to give a styling primitive something to be compared against.
   */
  referenceHtml?: string;
  /**
   * True when the component has no useful bare preview at all and should fall
   * through to its authored example.
   *
   * Deliberately separate from `requiresExamplePlayground`, which additionally
   * suppresses the prop CONTROLS. A reader on `Portal` still wants to see
   * `target` / `disabled` / `inheritAttributes` listed.
   */
  prefersFeaturedExample?: boolean;
  /**
   * True when the component mounts bare even though its manifest marks it compound. The manifest
   * does that for any component whose required `children` is a snippet, which the generator
   * cannot supply; a recipe that supplies `childrenHtml` satisfies it, so the component gets a
   * live preview instead of an empty stage. Not for real compound roots, whose children must be
   * structured sub-components.
   */
  mountsBare?: boolean;
};

/** Three numbered placeholder boxes, so a layout's tracks and gutters are visible. */
const PLACEHOLDER_BOXES = [1, 2, 3]
  .map(
    (n) =>
      `<div class="dx-recipe-box" style="padding:var(--cinder-space-4);border:1px dashed var(--cinder-border);border-radius:var(--cinder-radius-sm);background:var(--cinder-surface-inset);color:var(--cinder-text-muted);font-family:var(--cinder-font-mono);font-size:var(--cinder-text-xs)">Item ${n}</div>`,
  )
  .join('');

const PLACEHOLDER_SNIPPET_CHILDREN = `{#snippet children()}
  <div class="dx-recipe-box" style="padding: var(--cinder-space-4); border: 1px dashed var(--cinder-border); border-radius: var(--cinder-radius-sm); background: var(--cinder-surface-inset); color: var(--cinder-text-muted); font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs);">Item 1</div>
  <div class="dx-recipe-box" style="padding: var(--cinder-space-4); border: 1px dashed var(--cinder-border); border-radius: var(--cinder-radius-sm); background: var(--cinder-surface-inset); color: var(--cinder-text-muted); font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs);">Item 2</div>
  <div class="dx-recipe-box" style="padding: var(--cinder-space-4); border: 1px dashed var(--cinder-border); border-radius: var(--cinder-radius-sm); background: var(--cinder-surface-inset); color: var(--cinder-text-muted); font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs);">Item 3</div>
{/snippet}`;

const LAYOUT_RECIPE: PreviewRecipe = {
  childrenHtml: PLACEHOLDER_BOXES,
  snippetChildren: PLACEHOLDER_SNIPPET_CHILDREN,
};

const PREVIEW_RECIPES: Readonly<Record<string, PreviewRecipe>> = {
  // An action is a symbol in a circle; its name goes to assistive technology.
  'floating-action': {
    props: { 'aria-label': 'New message' },
    childrenHtml:
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>',
    snippetChildren: '<Plus size={20} aria-hidden="true" />',
    snippetImports: ["import Plus from '@lucide/svelte/icons/plus';"],
  },
  // Label has no authored example (Input and Textarea examples cover it) and a required
  // `children` snippet, so without this it had no preview at all.
  label: {
    mountsBare: true,
    childrenHtml: 'Email address',
    snippetChildren: 'Email address',
  },
  container: LAYOUT_RECIPE,
  grid: LAYOUT_RECIPE,
  'grid-item': LAYOUT_RECIPE,
  masonry: LAYOUT_RECIPE,
  'aspect-ratio': {
    childrenHtml:
      '<div style="display:grid;place-items:center;block-size:100%;background:var(--cinder-surface-inset);color:var(--cinder-text-muted);font-family:var(--cinder-font-mono);font-size:var(--cinder-text-xs)">Aspect-ratio content</div>',
    snippetChildren:
      '{#snippet children()}\n  <div style="display: grid; place-items: center; block-size: 100%; background: var(--cinder-surface-inset); color: var(--cinder-text-muted); font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs);">Aspect-ratio content</div>\n{/snippet}',
  },
  marquee: {
    props: { label: 'Announcements' },
    childrenHtml:
      '<span style="font-weight:600">New dark theme tokens are live</span><span aria-hidden="true">•</span><span>v0.4.1 now available</span><span aria-hidden="true">•</span><span>Try the updated component decision aid</span>',
    snippetChildren:
      '{#snippet children()}\n  <span style="font-weight: 600;">New dark theme tokens are live</span>\n  <span aria-hidden="true">•</span>\n  <span>v0.4.1 now available</span>\n  <span aria-hidden="true">•</span>\n  <span>Try the updated component decision aid</span>\n{/snippet}',
  },
  surface: {
    // A tone is only readable against another tone, and the component itself
    // supplies no padding — so the recipe supplies both the reference and the
    // inner spacing.
    referenceHtml:
      '<div style="padding:var(--cinder-space-4);border-radius:var(--cinder-radius-md);background:var(--cinder-surface);color:var(--cinder-text-muted);font-size:var(--cinder-text-sm)">Reference surface (default tone)</div>',
    childrenHtml:
      '<div style="padding:var(--cinder-space-4);color:var(--cinder-text-default);font-size:var(--cinder-text-sm)">This Surface, at the selected tone</div>',
    snippetChildren:
      '{#snippet children()}\n  <div style="padding: var(--cinder-space-4); color: var(--cinder-text-default); font-size: var(--cinder-text-sm);">This Surface, at the selected tone</div>\n{/snippet}',
  },
  // With nothing passed these draw nothing, or an empty frame, and what they need is markup or a
  // component a control cannot hold. A part of a compound points at the component it belongs to.
  'call-to-action': { prefersFeaturedExample: true },
  chip: { prefersFeaturedExample: true },
  citation: { prefersFeaturedExample: true },
  'dropdown-label': { prefersFeaturedExample: true },
  'dropdown-separator': { prefersFeaturedExample: true },
  'featured-icon': { prefersFeaturedExample: true },
  // Its match count and buttons follow a search and callbacks a control cannot hold.
  'find-bar': { prefersFeaturedExample: true },
  // Bare, it is a label over a number. Its job is a value that inherits a default until somebody
  // overrides it, which takes the editor its example passes.
  'parameter-field': { prefersFeaturedExample: true },
  footer: { prefersFeaturedExample: true },
  form: { prefersFeaturedExample: true },
  'guidance-region': { prefersFeaturedExample: true },
  'xy-pad': { prefersFeaturedExample: true },
  'plan-summary': { prefersFeaturedExample: true },
  'restart-state': { prefersFeaturedExample: true },
  'skip-link': { prefersFeaturedExample: true },
  'table-cell': { prefersFeaturedExample: true },
  text: { prefersFeaturedExample: true },
  'toast-region': { prefersFeaturedExample: true },
  'focus-trap': { prefersFeaturedExample: true },
  'click-away-listener': { prefersFeaturedExample: true },
  portal: { prefersFeaturedExample: true },
  // A Tooltip draws nothing until something it wraps is hovered or focused.
  tooltip: {
    childrenHtml:
      '<button type="button" class="cinder-button button-variant-secondary button-size-medium">Hover or focus me</button>',
    snippetChildren: '<Button variant="secondary" label="Hover or focus me" />',
    snippetImports: ["import { Button } from '@lostgradient/cinder';"],
  },
  // LocaleProvider renders a bare `{@render children?.()}` and ships no example. Give it content
  // to provide a locale to, so its Playground mounts something rather than an empty reserved frame.
  'locale-provider': {
    childrenHtml: 'Dates and numbers inside this provider format for its locale.',
    snippetChildren: 'Dates and numbers inside this provider format for its locale.',
  },
  // NavigationItem has no authored example (Navigation examples cover it) and a required
  // `children` snippet; like Label, the recipe supplies it so the item mounts as a real link.
  'navigation-item': {
    mountsBare: true,
    props: { href: '#navigation-item-preview' },
    childrenHtml: 'Projects',
    snippetChildren: 'Projects',
  },
};

/**
 * The recipe for a component, with the props written for it in `component-page-preview-content.ts`,
 * or `undefined` when it has neither.
 */
export function previewRecipeFor(kebabName: string): PreviewRecipe | undefined {
  const recipe = Object.hasOwn(PREVIEW_RECIPES, kebabName) ? PREVIEW_RECIPES[kebabName] : undefined;
  const written = previewContentFor(kebabName)?.props;
  if (written === undefined) return recipe;
  return { ...recipe, props: { ...written, ...recipe?.props } };
}
