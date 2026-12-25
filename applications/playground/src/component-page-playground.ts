/**
 * Pure helpers for the documentation page's interactive Playground.
 *
 * Adjustable controls are derived ONLY from structured manifest data (the
 * existing {@link ControlKind} discriminant) and prop defaults — never by
 * parsing example source. Prop shapes the generator can't render as a control
 * are skipped and surfaced as a visible "not adjustable here" note, so a
 * component with an exotic prop degrades gracefully instead of emitting a
 * broken control or invalid snippet.
 */
import { allowsPlainTextChildren } from './component-page-children-seed.ts';
import { previewContentFor } from './component-page-preview-content.ts';
import type { ComponentManifest, PropManifest } from './types.ts';

/**
 * Fields common to every {@link PlaygroundControl}, regardless of kind.
 *
 * `value` is the control's initial state: the value written for the component, else
 * the manifest default, else the control's empty state (`''` / `0` / `false`, or
 * the first option of a required choice). `hasDefault` records whether the manifest declared a default; the
 * snippet uses it to decide what to omit.
 */
type PlaygroundControlBase = {
  name: string;
  description?: string;
  hasDefault: boolean;
  /**
   * True when omitting the prop is invalid: the manifest marks it non-optional and
   * declares no default. An empty `0` or `''` is dropped from the live mount and
   * the snippet because a component never asked for it, but a required prop's `0` is
   * the value it needs (`QuotaMeter.used`, `Sparkbar.value`) and its `''` is the value
   * the reader chose by clearing it (`Image.alt`), so only an optional prop may lose
   * either. Absent means omission is valid.
   */
  required?: boolean;
};

/** A single adjustable control derived from a supported prop shape. */
export type PlaygroundControl = PlaygroundControlBase &
  (
    | { kind: 'boolean'; value: boolean }
    | { kind: 'text'; value: string; isChildren?: boolean }
    | { kind: 'number'; value: number }
    | { kind: 'select'; value: string; options: string[] }
  );

/** The current value of one control, keyed by prop name. */
export type PlaygroundValue = boolean | string | number;

/**
 * A prop no control can edit, such as `Breadcrumbs.items`, carrying the value
 * written for it in `component-page-preview-content.ts` so the preview shows a real
 * instance and copies as valid Svelte.
 *
 * Not a `PlaygroundControl`: `PlaygroundValue` is `boolean | string | number`
 * and is threaded through the snippet builder, the mount, and the page's
 * `$state`. Widening it to `unknown` to carry an object would touch all of that,
 * and a JSON textarea would remount the component with a parse failure on most
 * keystrokes.
 */
export type PlaygroundSeed = {
  name: string;
  description?: string;
  /** The literal handed to `mount`. */
  value: unknown;
  /** The same literal as copy-pasteable Svelte source. */
  source: string;
};

/**
 * Serialize a written value as Svelte SOURCE, not JSON: unquoted
 * identifier-safe keys and single-quoted strings, because `{"label":"Item one"}`
 * is valid but reads as JSON rather than as code a reader would have written.
 */
function formatValueLiteral(value: unknown): string {
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(formatValueLiteral).join(', ')}]`;
  const entries = Object.entries(value as Record<string, unknown>).map(
    ([key, entry]) =>
      `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : `'${key}'`}: ${formatValueLiteral(entry)}`,
  );
  return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`;
}

/**
 * The result of classifying a component's props for the Playground: the
 * controls we can render, and the names of props we deliberately skipped
 * (shown to the reader so the omission is explicit, not silent).
 */
export type PlaygroundModel = {
  controls: PlaygroundControl[];
  /**
   * Props carrying a written literal rather than a control. See
   * {@link PlaygroundSeed}.
   */
  seeds: PlaygroundSeed[];
  skipped: string[];
  /**
   * Names of the required props with no default that we cannot supply a
   * baseline for — the props that make a GENERATED preview invalid by
   * construction.
   *
   * Carried as names rather than a bare flag because the page has to tell the
   * reader WHY the generated snippet is missing. The previous boolean-only
   * shape left the page with nothing honest to say, so it printed "This
   * component has no adjustable props" — false whenever the component had
   * plenty of adjustable props and merely one required prop with no content.
   */
  unsatisfiedRequired: string[];
  /**
   * True when the component has a required prop with no default that we cannot
   * supply a baseline for. The page should then omit the generated preview +
   * snippet rather than emit an invalid one. Equivalent to
   * `unsatisfiedRequired.length > 0`; kept as a named field because it is the
   * question every call site actually asks.
   */
  hasUnsatisfiedRequired: boolean;
  /**
   * True when the component is better represented by its authored examples than
   * by the generic prop playground.
   */
  requiresExamplePlayground: boolean;
  /** Why the generic playground defers to an authored example. */
  examplePlaygroundReason: 'behavior' | 'structured-children' | undefined;
};

/**
 * Components documented through their authored examples rather than the generic
 * prop playground.
 *
 * The overlays are here for a specific reason: `Modal`, `Drawer`, and
 * `CommandPalette` all call `showModal()`, so seeding `open: true` would not put
 * a preview in the stage — it would blanket the entire documentation page in the
 * top layer and take the body scroll lock with it. `Popover` cannot be opened at
 * all without a `trigger` snippet to anchor against, which the generator has no
 * way to supply as focusable markup. Each of them ships a trigger-based
 * example that demonstrates the real interaction, which is what the stage shows
 * instead of an empty box.
 */
const BEHAVIOR_EXAMPLE_PLAYGROUND_COMPONENTS = new Set([
  'autocomplete',
  'spectrogram',
  // These closed-by-default overlays need state, anchors, or callbacks that a
  // bare mount cannot supply. Their authored examples provide the real working
  // interaction instead of an empty stage.
  'alert-dialog',
  'backdrop',
  'command-menu',
  'confirm-dialog',
  'modal',
  'drawer',
  'popover',
  // Listed defensively. CommandPalette is currently blocked anyway by its
  // required `items` snippet, so no `open` control is generated today — but it
  // is a `showModal()` dialog like the four above, so if that snippet ever
  // gets written content the blanket-the-page failure would come back silently.
  'command-palette',
  'disclosure-trigger',
  'duration-field',
  // A bare mount draws nothing: no trigger, no position, no children, or no
  // headings to list. Their examples supply those.
  'inline-confirm',
  'modal-region',
  'selection-popover',
  'table-of-contents',
  'tool-call-panel',
]);

/** Containers whose valid preview needs component-specific child composition. */
const STRUCTURED_CHILDREN_EXAMPLE_PLAYGROUND_COMPONENTS = new Set([
  'button-group',
  'checkbox-group',
  'form-field',
  'form-section',
  'grouped-list',
  'inspector',
  'scroll-area',
  'segmented-control',
  'side-navigation',
  'sidebar',
]);

function examplePlaygroundReasonFor(kebabName: string): PlaygroundModel['examplePlaygroundReason'] {
  if (BEHAVIOR_EXAMPLE_PLAYGROUND_COMPONENTS.has(kebabName)) return 'behavior';
  if (STRUCTURED_CHILDREN_EXAMPLE_PLAYGROUND_COMPONENTS.has(kebabName)) {
    return 'structured-children';
  }
  return undefined;
}

/**
 * The value written for a prop in `component-page-preview-content.ts`. `id` is the one required prop
 * with a derived value: it names the element to the page and nobody reads it.
 */
function writtenValue(prop: PropManifest, manifest: ComponentManifest): unknown {
  const props = previewContentFor(manifest.kebabName)?.props;
  if (props !== undefined && Object.hasOwn(props, prop.name)) return props[prop.name];
  return prop.name === 'id' && !prop.optional ? `${manifest.kebabName}-example` : undefined;
}

/**
 * Build a {@link PlaygroundModel} from a component manifest.
 *
 * Supported control shapes: `boolean -> switch`, `select -> segmented/select`,
 * `text -> input`, `number -> number input`. Other props are skipped unless a value
 * was written for them. A required prop with neither a default nor a written value
 * is listed in `unsatisfiedRequired`, so the page shows an example instead of a
 * preview built on a made-up value. The required `children` snippet is the
 * exception, because an empty text control satisfies it.
 */
export function buildPlaygroundModel(manifest: ComponentManifest): PlaygroundModel {
  const controls: PlaygroundControl[] = [];
  const seeds: PlaygroundSeed[] = [];
  const skipped: string[] = [];
  const unsatisfiedRequired: string[] = [];

  for (const prop of manifest.props) {
    // A choice whose documented default is prose, such as `Link.underline`'s "always, or hover for
    // more", names none of its options, so the control starts unset and the component decides.
    const defaultValue =
      prop.control.kind === 'select' &&
      !prop.control.options.some((option) => option === prop.defaultValue)
        ? undefined
        : prop.defaultValue;
    const required = !prop.optional && prop.defaultValue === undefined;
    // Spread description only when present — the control type uses an optional
    // `description?: string` under `exactOptionalPropertyTypes`.
    const base = {
      name: prop.name,
      hasDefault: defaultValue !== undefined,
      required,
      ...(prop.description !== undefined ? { description: prop.description } : {}),
    };
    // A prop with a manifest default starts there; the page puts any written value over it, so the
    // snippet can tell the two apart and prints the one that differs.
    const written = writtenValue(prop, manifest);
    const initial = defaultValue ?? written;
    switch (prop.control.kind) {
      case 'boolean':
        controls.push({ ...base, kind: 'boolean', value: initial === true });
        break;
      case 'select':
        controls.push({
          ...base,
          kind: 'select',
          options: prop.control.options,
          // An optional choice nobody made stays unset, so the component decides. Taking the first
          // option gave ParameterField a "pending" badge and drew Image at icon size.
          value:
            typeof initial === 'string' ? initial : required ? (prop.control.options[0] ?? '') : '',
        });
        break;
      case 'text':
        controls.push({ ...base, kind: 'text', value: typeof initial === 'string' ? initial : '' });
        if (required && typeof written !== 'string') unsatisfiedRequired.push(prop.name);
        break;
      case 'number':
        controls.push({
          ...base,
          kind: 'number',
          value: typeof initial === 'number' ? initial : 0,
        });
        if (required && typeof written !== 'number') unsatisfiedRequired.push(prop.name);
        break;
      default:
        // The `children` snippet is the one snippet with a control: a component that reads as plain
        // text (Badge, Button, …) takes it as element content. It starts with the text written for
        // the component, and with nothing when none was. Components whose children need structure
        // are excluded by `allowsPlainTextChildren`.
        if (
          prop.name === 'children' &&
          prop.control.kind === 'snippet' &&
          allowsPlainTextChildren(manifest)
        ) {
          controls.push({
            ...base,
            kind: 'text',
            isChildren: true,
            value: previewContentFor(manifest.kebabName)?.children ?? '',
          });
          break;
        }
        // An array, an object, or anything else no control can edit. A written value is supplied
        // to the mount and printed in the snippet; without one the prop keeps the component's own
        // default, and a required prop makes the preview impossible.
        if (typeof written === 'object' && written !== null) {
          seeds.push({ ...base, value: written, source: formatValueLiteral(written) });
          break;
        }
        if (written !== undefined) break;
        skipped.push(prop.name);
        if (required && prop.name !== 'children') unsatisfiedRequired.push(prop.name);
        break;
    }
  }

  const examplePlaygroundReason = examplePlaygroundReasonFor(manifest.kebabName);

  return {
    controls,
    seeds,
    skipped,
    unsatisfiedRequired,
    hasUnsatisfiedRequired: unsatisfiedRequired.length > 0,
    requiresExamplePlayground: examplePlaygroundReason !== undefined,
    examplePlaygroundReason,
  };
}

/**
 * Render one control's current value as a Svelte attribute fragment.
 *
 * Booleans always render explicitly — bare `name` for `true`, `name={false}` for
 * `false` — so a snippet faithfully reproduces the selected state even when the
 * component's default for that prop is `true` (omitting it would otherwise show
 * the default, contradicting the UI). String values that are safe for a
 * double-quoted attribute use the plain `name="value"` form; values containing a
 * quote, ampersand, or angle bracket fall back to a `name={"..."}` expression
 * with a JSON-escaped literal that copy-pastes as valid Svelte. Whether a prop is
 * emitted at all is decided by {@link buildSnippet}; this only formats it.
 */
function attributeFor(name: string, value: PlaygroundValue): string {
  if (typeof value === 'boolean') return value ? name : `${name}={false}`;
  if (typeof value === 'number') return `${name}={${value}}`;
  // `{` and `}` are NOT safe in a double-quoted Svelte attribute — `{expr}` is
  // interpolated there, so a value containing braces pastes as different (or
  // invalid) Svelte than the preview shows. `\n` is legal but emits literal
  // newlines inside the quotes, wrecking the snippet's formatting and
  // highlighting. All of them route to the JSON-escaped expression form.
  if (/["&<>{}\n]/.test(value)) return `${name}={${JSON.stringify(value)}}`;
  return `${name}="${value}"`;
}

/**
 * Decide whether a control's current value should appear in the snippet.
 *
 * When the prop has a real manifest default, emit it only when the current
 * value DIFFERS from that default — omitting an unchanged value renders
 * identically, keeping the snippet minimal. Crucially, clearing a non-empty
 * default to `''` differs from it, so `name=""` IS emitted (otherwise a paste
 * would silently revert to the default, contradicting the live UI).
 *
 * When the prop has NO manifest default, it starts written or empty (`0` / `''` /
 * `false`). An empty `''` is noise — `name=""` adds
 * nothing over omission — so empty strings are dropped; any other value stays
 * visible, since we cannot prove the component's own default matches the seed.
 */
function shouldEmit(control: PlaygroundControl, current: PlaygroundValue): boolean {
  if (control.hasDefault) return current !== control.value;
  // An untouched `0` is noise for the same reason an untouched `''` is: the
  // component never declared it. It is also actively wrong for `Image`, where
  // `width={0} height={0}` collapses the element to nothing however good the
  // `src` is. That only holds for a prop the component can do without. A REQUIRED
  // prop's `0` or `''` is a value the reader chose or the component needs (a
  // required `QuotaMeter.used`, a required `Image.alt` cleared to say the image is
  // decorative), and a snippet without it does not compile.
  if (control.required === true) return true;
  return current !== '' && current !== 0;
}

/**
 * Generate a copy-able Svelte snippet for the component from the live control
 * values. Each emitted control renders explicitly — booleans as bare `name` /
 * `name={false}`, strings as `name="value"`, numbers as `name={value}` — so the
 * snippet always reproduces the live UI state. {@link shouldEmit} governs which
 * props are included.
 *
 * @param exportName - The component's PascalCase export name, e.g. `Accordion`.
 * @param controls - The controls in display order.
 * @param values - Current value per control name.
 * @returns A single-element Svelte snippet string.
 */
/**
 * Escape a string for a Svelte **source** text-content context — the COPYABLE
 * snippet string this module builds, which interpolates the children value as
 * element content. If the user types `<`, `&`, or `{`, the pasted snippet would
 * be invalid or different Svelte (`<` opens a tag, `&` starts an entity, `{`
 * opens an expression). Escaping those three keeps the copied code rendering the
 * same literal text the live preview shows. `>` is left as-is — it is literal in
 * element text content.
 *
 * The live MOUNT path escapes separately and for a different context: it renders
 * the value through `createRawSnippet` as an HTML text string (see
 * `escapeHtmlText` in `component-page-live-preview.ts`, which escapes `&` and `<`
 * for an HTML text node). Both paths produce the same visible literal text; they
 * differ only in which characters each target syntax treats as special (`{` is
 * special in Svelte source, not in an HTML text node).
 */
function escapeSnippetText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\{/g, '&lbrace;');
}

/**
 * Serialized seed literals longer than this move out of the attribute list and
 * into a `<script>` preamble. An inline nine-field object array is not how
 * anyone writes this, and the snippet is meant to be copied.
 */
const INLINE_SEED_MAX_CHARS = 60;

export function buildSnippet(
  exportName: string,
  controls: PlaygroundControl[],
  values: Record<string, PlaygroundValue>,
  seeds: readonly PlaygroundSeed[] = [],
  importPath?: string,
  baselineProps: Readonly<Record<string, unknown>> = {},
  baselineChildren?: string,
  baselineImports: readonly string[] = [],
): string {
  // The `children` text control renders as element CONTENT, not an
  // attribute, so it is partitioned out of the attribute list.
  const childrenControl = controls.find((c) => c.kind === 'text' && c.isChildren);
  const childrenText =
    childrenControl !== undefined
      ? String(values[childrenControl.name] ?? childrenControl.value)
      : '';

  // Seeds are ALWAYS emitted — they are what the preview shows, and a required
  // one cannot be omitted without the snippet failing to compile. Short ones inline as an
  // expression attribute; long ones become `const` bindings in a preamble and
  // are referenced by the `{name}` shorthand.
  const inlineSeeds = seeds.filter((seed) => seed.source.length <= INLINE_SEED_MAX_CHARS);
  const preambleSeeds = seeds.filter((seed) => seed.source.length > INLINE_SEED_MAX_CHARS);

  const attributes = [
    ...Object.entries(baselineProps)
      .filter(([name, value]) => {
        const matchingControl = controls.find((control) => control.name === name);
        if (matchingControl === undefined) return true;
        // A recipe baseline is the initial rendered value, not an invisible
        // fallback. If the reader clears or resets its corresponding control,
        // omit the recipe prop so copied code and the live mount both receive
        // the component's native default.
        const current = values[matchingControl.name] ?? matchingControl.value;
        // When the control represents the recipe value and it is explicitly
        // emitted, let the control own the attribute. The baseline only fills a
        // gap for a matching value that the snippet generator intentionally
        // omits, preventing duplicate attributes in copied source.
        return current === value && !shouldEmit(matchingControl, current);
      })
      .flatMap(([name, value]) =>
        typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
          ? [attributeFor(name, value)]
          : [],
      ),
    ...controls
      .filter((control) => !(control.kind === 'text' && control.isChildren))
      .filter((control) => shouldEmit(control, values[control.name] ?? control.value))
      .map((control) => attributeFor(control.name, values[control.name] ?? control.value)),
    ...inlineSeeds.map((seed) => `${seed.name}={${seed.source}}`),
    ...preambleSeeds.map((seed) => `{${seed.name}}`),
  ];

  // One attribute fragment shared by both the self-closing and open/close forms,
  // so children is a single suffix concern rather than a parallel set of paths.
  const attributePart =
    attributes.length === 0
      ? ''
      : attributes.length === 1
        ? ` ${attributes[0]}`
        : `\n  ${attributes.join('\n  ')}\n`;

  // With children content, emit an open/close pair so the snippet copy-pastes as
  // a real labelled instance; otherwise keep the minimal self-closing form.
  const elementChildren =
    childrenText !== '' ? escapeSnippetText(childrenText) : (baselineChildren ?? '');
  const element =
    elementChildren !== ''
      ? `<${exportName}${attributePart}>${elementChildren}</${exportName}>`
      : attributes.length > 1
        ? `<${exportName}${attributePart}/>`
        : `<${exportName}${attributePart} />`;

  // Text the reader typed replaces the recipe's children, and with them the need for their imports.
  const childImports = childrenText === '' ? baselineImports : [];
  if (preambleSeeds.length === 0 && childImports.length === 0) return element;

  const imports = [
    ...childImports,
    ...(importPath === undefined ? [] : [`import { ${exportName} } from '${importPath}';`]),
    ...(preambleSeeds.length === 0 ? [] : ["import type { ComponentProps } from 'svelte';"]),
  ].map((statement) => `  ${statement}`);
  // The annotation keeps literals such as `tone: 'info'`, which a bare `const` widens to string.
  const declarations = preambleSeeds.map(
    (seed) =>
      `  const ${seed.name}: ComponentProps<typeof ${exportName}>['${seed.name}'] = ${seed.source};`,
  );
  const script = [imports, declarations].filter((lines) => lines.length > 0);
  return `<script lang="ts">\n${script.map((lines) => lines.join('\n')).join('\n\n')}\n</script>\n\n${element}`;
}
