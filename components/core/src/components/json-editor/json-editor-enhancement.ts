/**
 * The CodeMirror 6 runtime behind JsonEditor.
 *
 * Only `json-editor.svelte` reaches this module, and only through a dynamic `import()` when an
 * editor mounts, so the code-editor runtime is a separate chunk that pages without a JsonEditor
 * never download. Do not import it statically from anywhere on the component's public entry
 * path; `json-editor.bundle-boundary.test.ts` fails the build if one does.
 */
import { autocompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
  RangeSet,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  gutterLineClass,
  GutterMarker,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension,
  WidgetType,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { formatJson } from './json-editor-format.ts';
import { createSchemaCompletionSource } from './json-editor-schema-completion.ts';
import type { JsonEditorDiagnostic, JsonEditorSchema } from './json-editor.types.ts';

/** The settings that can change while an editor stays mounted. */
export interface JsonEditorDynamicOptions {
  /** Whether the editor refuses edits and keyboard focus. */
  disabled: boolean;
  /** Whether the editor refuses edits but stays focusable and selectable. */
  readonly: boolean;
  /** Whether long lines wrap instead of scrolling sideways. */
  wrap: boolean;
  /** The schema that drives completion, if any. */
  schema: JsonEditorSchema | undefined;
  /** Text shown while the document is empty. */
  placeholder: string | undefined;
  /** ARIA attributes for the editable element, which has no native label or description. */
  attributes: Readonly<Record<string, string>>;
}

/** Everything needed to create an editor. */
export interface JsonEditorOptions extends JsonEditorDynamicOptions {
  /** The element the editor is appended to. */
  parent: HTMLElement;
  /** The initial JSON source. */
  document: string;
  /** Called with the new source after each edit the user makes, never after a programmatic update. */
  onChange: (value: string) => void;
}

/** A mounted editor and the operations the component needs from it. */
export interface JsonEditorHandle {
  /** The underlying CodeMirror view. */
  readonly view: EditorView;
  /** Replace the document without reporting a user edit. */
  setDocument: (text: string) => void;
  /** Apply settings that may change while the editor stays mounted. */
  update: (options: JsonEditorDynamicOptions) => void;
  /** Pretty-print the document. Returns `false` when it is empty, invalid, or read-only and nothing changed. */
  format: () => boolean;
  /** Mark these lines as problems, each with the message shown under it. Replaces the earlier marks. */
  setProblems: (problems: readonly JsonEditorDiagnostic[]) => void;
  /** Move the caret to the start of a one-based line, scroll it into view, and focus the editor. */
  focusLine: (line: number) => void;
  /** Move keyboard focus into the editor. */
  focus: () => void;
  /** Remove the editor and release its listeners and timers. */
  destroy: () => void;
}

const programmaticChange = Annotation.define<boolean>();

const singleLineClass = 'cinder-json-editor__cm--single-line';
const problemLineClass = 'cinder-json-editor__line--problem';
const problemGutterClass = 'cinder-json-editor__gutter--problem';
const problemMessageClass = 'cinder-json-editor__problem';
const problemBarWidth = '3px';
const metricsProbeClass = 'cinder-json-editor__metrics';
const editorLineHeight = '1.5';

const highlightStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--cinder-accent-text)' },
  { tag: tags.string, color: 'var(--cinder-status-success-text)' },
  { tag: tags.number, color: 'var(--cinder-status-warning-text)' },
  { tag: [tags.bool, tags.null], color: 'var(--cinder-status-info-text)' },
  {
    tag: [tags.punctuation, tags.separator, tags.brace, tags.squareBracket],
    color: 'var(--cinder-text-muted)',
  },
]);

/**
 * The editor's content height for `rows` lines: each is 1.5em tall, plus the one top padding. A
 * capped editor then shows whole lines at rest and the line after them wholly out of view, not a
 * sliver of the next line cut through its glyphs. The bottom edge needs no padding of its own: the
 * last line's leading is the breathing room.
 */
const contentHeight = (rows: string): string => `calc(${rows} * 1.5em + var(--cinder-space-1))`;

// A shadow on each edge that has more content beyond it, painted whatever the platform does with
// scrollbars (an overlay bar hides, and a headless or touch browser paints none), so a body that
// scrolls always says so. Each shadow is covered by a surface-coloured gradient that scrolls with
// the content (`local`), which uncovers the shadow only while there is content past that edge.
const editorSurface = 'var(--_cinder-json-editor-surface, var(--cinder-control-background))';
const edgeShadow = 'color-mix(in oklab, var(--cinder-text-default) 22%, transparent)';
const scrollEdgeShadows = {
  backgroundImage: [
    `linear-gradient(${editorSurface} 30%, transparent)`,
    `linear-gradient(transparent, ${editorSurface} 70%)`,
    `linear-gradient(to left, ${editorSurface} 30%, transparent)`,
    `linear-gradient(to bottom, ${edgeShadow}, transparent)`,
    `linear-gradient(to top, ${edgeShadow}, transparent)`,
    `linear-gradient(to left, ${edgeShadow}, transparent)`,
  ].join(', '),
  backgroundRepeat: 'no-repeat',
  backgroundPosition: 'left top, left bottom, right top, left top, left bottom, right top',
  backgroundSize: '100% 1.5rem, 100% 1.5rem, 1.5rem 100%, 100% 0.5rem, 100% 0.5rem, 0.5rem 100%',
  backgroundAttachment: 'local, local, local, scroll, scroll, scroll',
};

// CodeMirror injects its own rules without a cascade layer, and an unlayered rule beats anything
// inside `@layer cinder.components`, so the editor is themed here and not in `json-editor.css`.
// The frame (border, radius, focus ring, status and Format) is the component's own element around the
// editor, so this theme draws no border of its own: the frame clips the gutter to its radius.
const theme = EditorView.theme({
  '&': {
    fontFamily: 'var(--cinder-font-mono)',
    fontSize: 'var(--cinder-text-sm)',
    color: 'var(--cinder-text-default)',
    backgroundColor: 'transparent',
    minWidth: '0',
    maxHeight: contentHeight('var(--_cinder-json-editor-rows, 8)'),
  },
  // The quiet focus ring wraps the whole frame, so the editor draws none of its own.
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: editorLineHeight,
    overflow: 'auto',
    ...scrollEdgeShadows,
  },
  // One line of text in the editor's font, never seen: its height is the line height.
  [`.${metricsProbeClass}`]: {
    position: 'absolute',
    insetBlockStart: '0',
    insetInlineStart: '0',
    lineHeight: editorLineHeight,
    visibility: 'hidden',
    pointerEvents: 'none',
  },
  // An always-painted scrollbar, so a body that scrolls says so. Chrome and Safari draw a
  // persistent bar only from the `::-webkit-scrollbar` rules (setting `scrollbar-width` or
  // `scrollbar-color` there keeps the overlay bar that fades away), so the standard properties
  // are left to engines that have no such pseudo-element.
  '@supports not selector(::-webkit-scrollbar)': {
    '.cm-scroller': {
      scrollbarWidth: 'thin',
      scrollbarColor: 'var(--cinder-scrollbar-thumb) var(--cinder-scrollbar-track)',
    },
  },
  '.cm-scroller::-webkit-scrollbar': {
    inlineSize: 'var(--cinder-scrollbar-size)',
    blockSize: 'var(--cinder-scrollbar-size)',
  },
  '.cm-scroller::-webkit-scrollbar-track': { background: 'var(--cinder-scrollbar-track)' },
  '.cm-scroller::-webkit-scrollbar-thumb': {
    background: 'var(--cinder-scrollbar-thumb)',
    borderRadius: 'var(--cinder-radius-sm)',
  },
  '.cm-scroller::-webkit-scrollbar-thumb:hover': {
    background: 'var(--cinder-scrollbar-thumb-hover)',
  },
  '.cm-scroller::-webkit-scrollbar-corner': { background: 'var(--cinder-scrollbar-track)' },
  // Three rows is the least an editor shows, so an empty one still reads as an editor.
  '.cm-content, .cm-gutter': { minHeight: contentHeight('3') },
  '.cm-content': {
    padding: 'var(--cinder-space-1) 0 0',
    caretColor: 'var(--cinder-text-default)',
  },
  '.cm-line': { padding: '0 var(--cinder-space-2)' },
  '.cm-gutters': {
    // A disabled editor sets `--_cinder-json-editor-gutter` so the gutter takes the same surface
    // as the frame instead of a lighter strip beside it.
    backgroundColor: 'var(--_cinder-json-editor-gutter, var(--cinder-surface-raised))',
    color: 'var(--cinder-text-muted)',
    border: 'none',
    borderRight: '1px solid var(--cinder-control-border)',
  },
  '.cm-gutterElement': { padding: '0 var(--cinder-space-2) 0 var(--cinder-space-3)' },
  // A single line has nothing to number, so its gutter is not drawn.
  [`&.${singleLineClass} .cm-gutters`]: { display: 'none' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--cinder-text-default)' },
  // Fold markers appear while the pointer is over the gutter or the editor has focus.
  '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer', padding: '0 var(--cinder-space-1)' },
  '.cm-foldGutter span': { opacity: '0' },
  '.cm-gutters:hover .cm-foldGutter span, &.cm-focused .cm-foldGutter span': { opacity: '1' },
  '.cm-placeholder': { color: 'var(--cinder-text-muted)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'transparent',
    outline: '1px solid var(--cinder-text-muted)',
  },
  // A marked line and the message under it are one tinted rectangle the width of the text area,
  // with a red bar down its inline start; the gutter takes no fill, so the mark is never a stepped
  // shape, and only the line's number turns red. The bar takes its width out of the line's own
  // inline-start padding, so it moves no text.
  [`.${problemLineClass}, .${problemMessageClass}`]: {
    backgroundColor: 'var(--cinder-status-danger-background)',
    borderInlineStart: `${problemBarWidth} solid var(--cinder-status-danger-solid)`,
    paddingInlineStart: `calc(var(--cinder-space-2) - ${problemBarWidth})`,
  },
  [`.cm-gutterElement.${problemGutterClass}`]: {
    color: 'var(--cinder-status-danger-text)',
    fontWeight: '600',
  },
  [`.${problemMessageClass}`]: {
    // Zero width with a full-width minimum, so a long message wraps inside the visible editor
    // instead of widening the scrolling content to fit it on one line.
    boxSizing: 'border-box',
    inlineSize: '0',
    minInlineSize: '100%',
    display: 'flex',
    alignItems: 'flex-start',
    gap: 'var(--cinder-space-1-5)',
    // The inline-start padding is the marked line's, set with its bar above.
    paddingInlineEnd: 'var(--cinder-space-2)',
    paddingBlockEnd: 'var(--cinder-space-1)',
    color: 'var(--cinder-status-danger-text)',
    fontFamily: 'var(--cinder-font-sans)',
    fontSize: 'var(--cinder-text-xs)',
    fontWeight: '500',
    whiteSpace: 'normal',
  },
  [`.${problemMessageClass} svg`]: { flex: 'none', marginBlockStart: '0.3em' },
  '.cm-tooltip': {
    backgroundColor: 'var(--cinder-surface-raised)',
    color: 'var(--cinder-text-default)',
    border: '1px solid var(--cinder-control-border)',
    borderRadius: 'var(--cinder-control-radius)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--cinder-accent-solid)',
    color: 'var(--cinder-accent-contrast)',
  },
});

/** Replace the lines the editor marks as a problem. */
const setProblems = StateEffect.define<readonly JsonEditorDiagnostic[]>();

/** The problems the component last sent, as line numbers and messages. */
const problemField = StateField.define<readonly JsonEditorDiagnostic[]>({
  create: () => [],
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setProblems)) return effect.value;
    return value;
  },
});

/** The message block drawn under a marked line. */
class ProblemMessage extends WidgetType {
  constructor(private readonly message: string) {
    super();
  }

  override eq(other: ProblemMessage): boolean {
    return other.message === this.message;
  }

  override toDOM(): HTMLElement {
    const block = document.createElement('div');
    block.className = problemMessageClass;
    const svgNamespace = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(svgNamespace, 'svg');
    for (const [name, value] of Object.entries({
      width: '14',
      height: '14',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    })) {
      icon.setAttribute(name, value);
    }
    for (const data of [
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
      'M12 9v4',
      'M12 17h.01',
    ]) {
      const path = document.createElementNS(svgNamespace, 'path');
      path.setAttribute('d', data);
      icon.append(path);
    }
    const text = document.createElement('span');
    text.textContent = this.message;
    block.append(icon, text);
    return block;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

class ProblemGutterMarker extends GutterMarker {
  override elementClass = problemGutterClass;
}

const problemGutterMarker = new ProblemGutterMarker();

function problemDecorations(state: EditorState): DecorationSet {
  const ranges = [];
  for (const problem of state.field(problemField)) {
    if (problem.line < 1 || problem.line > state.doc.lines) continue;
    const line = state.doc.line(problem.line);
    ranges.push(Decoration.line({ class: problemLineClass }).range(line.from));
    ranges.push(
      Decoration.widget({
        widget: new ProblemMessage(problem.message),
        block: true,
        side: 1,
      }).range(line.to),
    );
  }
  return Decoration.set(ranges, true);
}

function problemGutterMarkers(state: EditorState): RangeSet<GutterMarker> {
  const markers = [];
  for (const problem of state.field(problemField)) {
    if (problem.line < 1 || problem.line > state.doc.lines) continue;
    markers.push(problemGutterMarker.range(state.doc.line(problem.line).from));
  }
  return RangeSet.of(markers, true);
}

/** Pretty-print the whole document. Returns `false` when it is empty, invalid, or read-only. */
export function formatJsonDocument(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const formatted = formatJson(view.state.doc.toString());
  if (formatted === undefined) return false;
  if (formatted === view.state.doc.toString()) return true;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: formatted },
    selection: { anchor: Math.min(view.state.selection.main.head, formatted.length) },
    userEvent: 'input.format',
  });
  return true;
}

function dynamicExtensions(options: JsonEditorDynamicOptions): Extension[] {
  return [
    options.disabled ? EditorView.editable.of(false) : [],
    options.disabled || options.readonly ? EditorState.readOnly.of(true) : [],
    options.wrap ? EditorView.lineWrapping : [],
    options.schema === undefined
      ? []
      : autocompletion({
          override: [createSchemaCompletionSource(options.schema)],
          icons: false,
        }),
    options.placeholder === undefined ? [] : placeholderExtension(options.placeholder),
    EditorView.contentAttributes.of({
      // The editable area is the scroll region's only focusable content, but axe does not count a
      // bare `contenteditable` as focusable, so a scrolling editor would fail its keyboard-access
      // rule. An explicit zero keeps the one tab stop and names it; a disabled editor has none.
      ...(options.disabled ? {} : { tabindex: '0' }),
      spellcheck: 'false',
      autocorrect: 'off',
      autocapitalize: 'off',
      ...options.attributes,
    }),
  ];
}

// CodeMirror skips measuring an editor that is wholly outside the window, so one that mounts below
// the fold draws its gutter from a 14px line estimate with no top padding, and the line numbers
// drift further from their lines the further down they are, until the editor scrolls into view. A
// capture beyond the viewport never scrolls it there. A pending scroll target is the one thing
// that makes a measure run anyway, so the editor asks for one, tagged by an unusual margin, and
// this handler swallows exactly that scroll: measuring never moves the page, and every other
// scroll (focusLine, typing) happens as before.
const measureRequestMargin = 0.125;

function measureRequest(position: number): StateEffect<unknown> {
  return EditorView.scrollIntoView(position, { y: 'nearest', yMargin: measureRequestMargin });
}

const swallowMeasureRequests = EditorView.scrollHandler.of(
  (_view, _range, scroll) => scroll.yMargin === measureRequestMargin,
);

/** Create a CodeMirror editor for JSON in `options.parent`. */
export function createJsonEditor(options: JsonEditorOptions): JsonEditorHandle {
  const dynamic = new Compartment();
  // CodeMirror reads its lines' heights again only when it thinks the content changed; a new
  // theme is the public way to say so, so a metrics change swaps in an empty one.
  const remeasure = new Compartment();
  const view = new EditorView({
    parent: options.parent,
    scrollTo: measureRequest(0),
    state: EditorState.create({
      doc: options.document,
      extensions: [
        lineNumbers(),
        foldGutter(),
        problemField,
        EditorView.decorations.compute([problemField], problemDecorations),
        gutterLineClass.compute([problemField], problemGutterMarkers),
        EditorView.editorAttributes.compute(['doc'], (state) =>
          state.doc.lines < 2 ? { class: singleLineClass } : {},
        ),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        json(),
        syntaxHighlighting(highlightStyle),
        // Tab is deliberately unbound so keyboard users can always leave the editor.
        keymap.of([
          // CodeMirror names a shifted letter two ways: the capital letter where the key event
          // carries it, and shift plus the base letter where Option rewrites the character.
          { key: 'Alt-F', run: formatJsonDocument },
          { key: 'Shift-Alt-f', run: formatJsonDocument },
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
        ]),
        theme,
        swallowMeasureRequests,
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          if (
            update.transactions.some((transaction) => transaction.annotation(programmaticChange))
          ) {
            return;
          }
          options.onChange(update.state.doc.toString());
        }),
        dynamic.of(dynamicExtensions(options)),
        remeasure.of([]),
      ],
    }),
  });

  // Line metrics can change after mount without the editor's box changing size: the stylesheet
  // that sets the font size arrives after the editor chunk, or a density or theme switch. The
  // content keeps the height CodeMirror last measured as its minimum, so it cannot show the
  // change; a hidden one-line probe in the editor's font can. When its height changes, measure
  // again, wherever the editor is.
  const metricsProbe = document.createElement('span');
  metricsProbe.className = metricsProbeClass;
  metricsProbe.setAttribute('aria-hidden', 'true');
  metricsProbe.textContent = '0';
  view.dom.append(metricsProbe);
  const measureAgain = (): void => {
    view.dispatch({
      effects: [
        measureRequest(view.state.selection.main.head),
        remeasure.reconfigure(EditorView.theme({})),
      ],
    });
  };
  const metricsResize =
    typeof ResizeObserver === 'function' ? new ResizeObserver(measureAgain) : undefined;
  metricsResize?.observe(metricsProbe);
  // A change of width needs the same pass. CodeMirror's own observer on the scroll region drops a
  // resize that lands within 75 ms of its last update, and re-reads wrapped line heights only
  // when it saw the width change itself. An editor that lays out narrow (a phone, or a tab panel
  // that was hidden when the editor mounted) can keep the heights it estimated for unwrapped
  // text, so its line numbers sit beside the wrong wrapped rows until something else forces a
  // measure. Watching the width here makes that measure certain.
  let observedWidth = 0;
  const widthResize =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          const width = view.scrollDOM.clientWidth;
          if (width === observedWidth) return;
          observedWidth = width;
          if (width > 0) measureAgain();
        })
      : undefined;
  widthResize?.observe(view.scrollDOM);

  return {
    view,
    setDocument(text) {
      if (text === view.state.doc.toString()) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: Math.min(view.state.selection.main.head, text.length) },
        annotations: programmaticChange.of(true),
      });
    },
    update(next) {
      view.dispatch({ effects: dynamic.reconfigure(dynamicExtensions(next)) });
    },
    format: () => formatJsonDocument(view),
    setProblems(problems) {
      view.dispatch({ effects: setProblems.of(problems) });
    },
    focusLine(line) {
      const target = view.state.doc.line(
        Math.min(Math.max(1, Math.trunc(line)), view.state.doc.lines),
      );
      view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
      view.focus();
    },
    focus: () => view.focus(),
    destroy: () => {
      metricsResize?.disconnect();
      widthResize?.disconnect();
      view.destroy();
    },
  };
}
