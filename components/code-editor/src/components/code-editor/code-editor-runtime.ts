/**
 * The CodeMirror 6 runtime behind CodeEditor.
 *
 * Only `code-editor-loaders.ts` reaches this module, through a dynamic `import()` when an editor
 * mounts, so the editor runtime is a separate chunk that pages without a CodeEditor never
 * download. Do not import it statically from anywhere on the component's public entry path.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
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
  Transaction,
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

import { minimalChange, normalizeLineBreaks } from './code-editor-change.ts';
import type { CodeEditorDiagnostic } from './code-editor.types.ts';

/** The settings that can change while an editor stays mounted. */
export interface CodeEditorDynamicOptions {
  /** Whether the editor refuses edits and keyboard focus. */
  disabled: boolean;
  /** Whether the editor refuses edits but stays focusable and selectable. */
  readonly: boolean;
  /** Whether long lines wrap instead of scrolling sideways. */
  wrap: boolean;
  /** Whether Tab indents instead of moving focus. */
  tabIndents: boolean;
  /** Text shown while the document is empty. */
  placeholder: string | undefined;
  /** ARIA attributes for the editable element, which has no native label or description. */
  attributes: Readonly<Record<string, string>>;
  /** Extensions a component built on CodeEditor adds. */
  extensions: Extension;
}

/** Everything needed to create an editor. */
export interface CodeEditorOptions extends CodeEditorDynamicOptions {
  /** The element the editor is appended to. */
  parent: HTMLElement;
  /** The initial source. */
  document: string;
  /** The language extension. */
  language: Extension;
  /** The class name that the editor's own elements are named after. */
  classPrefix: string;
  /** Called with the new source after each edit the person makes, never after `setDocument`. */
  onChange: (value: string) => void;
}

/** A mounted editor and the operations the component needs from it. */
export interface CodeEditorHandle {
  /** The underlying CodeMirror view. */
  readonly view: EditorView;
  /** Apply an outside change as one replacement, outside the person's undo history. */
  setDocument: (text: string) => void;
  /** Change the language. */
  setLanguage: (language: Extension) => void;
  /** Apply settings that may change while the editor stays mounted. */
  update: (options: CodeEditorDynamicOptions) => void;
  /** Mark these lines as problems, each with the message shown under it. Replaces the earlier marks. */
  setDiagnostics: (diagnostics: readonly CodeEditorDiagnostic[]) => void;
  /** Move the caret to the start of a one-based line, scroll it into view, and focus the editor. */
  focusLine: (line: number) => void;
  /** Move keyboard focus into the editor. */
  focus: () => void;
  /** Remove the editor and release its listeners and timers. */
  destroy: () => void;
}

const programmaticChange = Annotation.define<boolean>();

const problemBarWidth = '3px';
const editorLineHeight = '1.5';
const keysThatKeepTabFree = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

const highlightStyle = HighlightStyle.define([
  {
    tag: [tags.propertyName, tags.definition(tags.propertyName)],
    color: 'var(--cinder-accent-text)',
  },
  { tag: [tags.keyword, tags.heading, tags.link, tags.url], color: 'var(--cinder-accent-text)' },
  { tag: [tags.string, tags.regexp, tags.monospace], color: 'var(--cinder-status-success-text)' },
  { tag: tags.number, color: 'var(--cinder-status-warning-text)' },
  {
    tag: [tags.bool, tags.null, tags.typeName, tags.className, tags.atom],
    color: 'var(--cinder-status-info-text)',
  },
  {
    tag: [
      tags.punctuation,
      tags.separator,
      tags.brace,
      tags.squareBracket,
      tags.comment,
      tags.meta,
      tags.processingInstruction,
    ],
    color: 'var(--cinder-text-muted)',
  },
  { tag: tags.heading, fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]);

/**
 * The editor's content height for `rows` lines: each is 1.5em tall, plus the one top padding. A
 * capped editor then shows whole lines at rest and the line after them wholly out of view, not a
 * sliver of the next line cut through its glyphs. The bottom edge needs no padding of its own: the
 * last line's leading is the breathing room.
 */
const contentHeight = (rows: string): string => `calc(${rows} * 1.5em + var(--cinder-space-1))`;

const themes = new Map<string, Extension>();

/**
 * CodeMirror injects its own rules without a cascade layer, and an unlayered rule beats anything
 * inside `@layer cinder.components`, so the editor is themed here and not in `code-editor.css`.
 * The frame (border, radius and focus ring) is the component's own element around the editor, so
 * this theme draws no border of its own: the frame clips the gutter to its radius.
 */
function createTheme(classPrefix: string): Extension {
  const existing = themes.get(classPrefix);
  if (existing) return existing;
  // The same tone in both themes' shadows: dark, never a pale glow on a dark surface.
  const edgeShadow = 'var(--cinder-scroll-shadow-color)';
  const selection = {
    backgroundColor: 'color-mix(in oklch, var(--cinder-accent-solid), transparent 70%)',
  };
  const theme = EditorView.theme({
    '&': {
      fontFamily: 'var(--cinder-font-mono)',
      // The textarea's size, floor included, so touch never zooms and the text does not resize.
      fontSize: 'max(var(--cinder-text-sm), var(--_cinder-field-text-floor, 0px))',
      color: 'var(--cinder-text-default)',
      backgroundColor: 'transparent',
      minWidth: '0',
      maxHeight: contentHeight(`var(--_${classPrefix}-rows, 8)`),
    },
    // The quiet focus ring wraps the whole frame, so the editor draws none of its own.
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'inherit',
      lineHeight: editorLineHeight,
      overflow: 'auto',
    },
    // A shadow on each edge that has more content beyond it, painted whatever the platform does
    // with scrollbars (an overlay bar hides, and a headless or touch browser paints none). It is
    // its own layer above the content, so a marked line's tint never covers it; `showScrollCues`
    // sizes each gradient.
    [`.${classPrefix}__cue`]: {
      position: 'absolute',
      zIndex: '250',
      pointerEvents: 'none',
      backgroundImage: [
        `linear-gradient(to bottom, ${edgeShadow}, transparent)`,
        `linear-gradient(to top, ${edgeShadow}, transparent)`,
        `linear-gradient(to left, ${edgeShadow}, transparent)`,
      ].join(', '),
      backgroundRepeat: 'no-repeat',
      backgroundPosition: 'left top, left bottom, right top',
      backgroundSize: '0 0, 0 0, 0 0',
    },
    // `drawSelection` hides the native caret and selection and draws its own.
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--cinder-text-default)' },
    '.cm-selectionBackground': selection,
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': selection,
    // One line of text in the editor's font, never seen: its height is the line height.
    [`.${classPrefix}__metrics`]: {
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
    '.cm-content': { padding: 'var(--cinder-space-1) 0 0' },
    '.cm-line': { padding: '0 var(--cinder-space-2)' },
    '.cm-gutters': {
      // A disabled editor sets the gutter variable so the gutter takes the same surface as the
      // frame instead of a lighter strip beside it.
      backgroundColor: `var(--_${classPrefix}-gutter, var(--cinder-surface-raised))`,
      color: 'var(--cinder-text-muted)',
      border: 'none',
      borderRight: '1px solid var(--cinder-control-border)',
    },
    '.cm-gutterElement': { padding: '0 var(--cinder-space-2) 0 var(--cinder-space-3)' },
    // A single line has nothing to number, so its gutter is not drawn.
    [`&.${classPrefix}__cm--single-line .cm-gutters`]: { display: 'none' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--cinder-text-default)' },
    // Both gutters have set widths, so the textarea can reserve the same room before they exist
    // (`code-editor.css`).
    '.cm-lineNumbers .cm-gutterElement': {
      boxSizing: 'border-box',
      minInlineSize: `calc(var(--_${classPrefix}-gutter-digits, 2) * 1ch + var(--cinder-space-3) + var(--cinder-space-2))`,
    },
    '.cm-foldGutter': { inlineSize: 'calc(1.5ch + 2 * var(--cinder-space-1))' },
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
    // with a bar down its inline start; the gutter takes no fill, so the mark is never a stepped
    // shape, and only the line's number turns colour. The bar takes its width out of the line's own
    // inline-start padding, so it moves no text.
    [`.${classPrefix}__line--problem, .${classPrefix}__problem`]: {
      backgroundColor: 'var(--cinder-status-danger-background)',
      borderInlineStart: `${problemBarWidth} solid var(--cinder-status-danger-solid)`,
      paddingInlineStart: `calc(var(--cinder-space-2) - ${problemBarWidth})`,
    },
    [`.cm-gutterElement.${classPrefix}__gutter--problem`]: {
      color: 'var(--cinder-status-danger-text)',
      fontWeight: '600',
    },
    [`.${classPrefix}__problem`]: {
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
    [`.${classPrefix}__problem svg`]: { flex: 'none', marginBlockStart: '0.3em' },
    // A warning takes the warning tone, and a circle where an error has a triangle.
    [`.${classPrefix}__line--warning, .${classPrefix}__problem.${classPrefix}__problem--warning`]: {
      backgroundColor: 'var(--cinder-status-warning-background)',
      borderInlineStart: `${problemBarWidth} solid var(--cinder-status-warning-solid)`,
      paddingInlineStart: `calc(var(--cinder-space-2) - ${problemBarWidth})`,
    },
    [`.${classPrefix}__problem.${classPrefix}__problem--warning`]: {
      color: 'var(--cinder-status-warning-text)',
    },
    [`.cm-gutterElement.${classPrefix}__gutter--warning`]: {
      color: 'var(--cinder-status-warning-text)',
      fontWeight: '600',
    },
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
  themes.set(classPrefix, theme);
  return theme;
}

/** Replace the lines the editor marks as a problem. */
const setDiagnosticsEffect = StateEffect.define<readonly CodeEditorDiagnostic[]>();

/** The problems the component last sent. */
const diagnosticsField = StateField.define<readonly CodeEditorDiagnostic[]>({
  create: () => [],
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setDiagnosticsEffect)) return effect.value;
    }
    return value;
  },
});

const triangle = [
  'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
  'M12 9v4',
  'M12 17h.01',
];
const circle = ['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20', 'M12 8v4', 'M12 16h.01'];

/** The message block drawn under a marked line. */
class ProblemMessage extends WidgetType {
  constructor(
    private readonly message: string,
    private readonly severity: CodeEditorDiagnostic['severity'],
    private readonly classPrefix: string,
  ) {
    super();
  }

  override eq(other: ProblemMessage): boolean {
    return other.message === this.message && other.severity === this.severity;
  }

  override toDOM(): HTMLElement {
    const block = document.createElement('div');
    block.className = `${this.classPrefix}__problem`;
    if (this.severity === 'warning') block.classList.add(`${this.classPrefix}__problem--warning`);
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
    for (const data of this.severity === 'warning' ? circle : triangle) {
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
  constructor(override readonly elementClass: string) {
    super();
  }
}

/** The diagnostics that name a line the document has. */
function diagnosticsInRange(state: EditorState): CodeEditorDiagnostic[] {
  return state
    .field(diagnosticsField)
    .filter((diagnostic) => diagnostic.line >= 1 && diagnostic.line <= state.doc.lines);
}

function diagnosticExtensions(classPrefix: string): Extension {
  const markers = {
    error: new ProblemGutterMarker(`${classPrefix}__gutter--problem`),
    warning: new ProblemGutterMarker(`${classPrefix}__gutter--warning`),
  };
  const lineClass = {
    error: `${classPrefix}__line--problem`,
    warning: `${classPrefix}__line--warning`,
  };
  return [
    diagnosticsField,
    EditorView.decorations.compute([diagnosticsField], (state): DecorationSet => {
      const ranges = [];
      for (const diagnostic of diagnosticsInRange(state)) {
        const line = state.doc.line(diagnostic.line);
        ranges.push(Decoration.line({ class: lineClass[diagnostic.severity] }).range(line.from));
        ranges.push(
          Decoration.widget({
            widget: new ProblemMessage(diagnostic.message, diagnostic.severity, classPrefix),
            block: true,
            side: 1,
          }).range(line.to),
        );
      }
      return Decoration.set(ranges, true);
    }),
    gutterLineClass.compute([diagnosticsField], (state): RangeSet<GutterMarker> => {
      return RangeSet.of(
        diagnosticsInRange(state).map((diagnostic) =>
          markers[diagnostic.severity].range(state.doc.line(diagnostic.line).from),
        ),
        true,
      );
    }),
  ];
}

function dynamicExtensions(options: CodeEditorDynamicOptions): Extension[] {
  return [
    options.extensions,
    options.disabled ? EditorView.editable.of(false) : [],
    options.disabled || options.readonly ? EditorState.readOnly.of(true) : [],
    options.wrap ? EditorView.lineWrapping : [],
    options.tabIndents ? tabIndentExtensions : [],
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

const tabIndentExtensions: Extension = [
  keymap.of([indentWithTab]),
  // An observer sees every key, whichever binding claims it. Escape frees Tab with no time limit,
  // not for CodeMirror's two seconds, so a person who reads the announcement first still gets out;
  // the next key that is neither Tab nor a modifier gives Tab back to indentation.
  EditorView.domEventObservers({
    keydown: (event, view) => {
      if (event.key === 'Escape') view.setTabFocusMode(true);
      else if (!keysThatKeepTabFree.has(event.key)) view.setTabFocusMode(false);
    },
  }),
  EditorView.domEventHandlers({
    blur: (_event, view) => {
      view.setTabFocusMode(false);
    },
  }),
];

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

const scrollCues = new WeakMap<EditorView, HTMLElement>();

/** Size each edge shadow to whether there is content past that edge, clear of the scrollbars. */
function showScrollCues(view: EditorView): void {
  const cue = scrollCues.get(view);
  if (!cue) return;
  view.requestMeasure({
    key: cue,
    read: ({ scrollDOM }) => ({
      above: scrollDOM.scrollTop > 0,
      below: scrollDOM.scrollTop + scrollDOM.clientHeight < scrollDOM.scrollHeight - 1,
      right: scrollDOM.scrollLeft + scrollDOM.clientWidth < scrollDOM.scrollWidth - 1,
      inlineScrollbar: scrollDOM.offsetWidth - scrollDOM.clientWidth,
      blockScrollbar: scrollDOM.offsetHeight - scrollDOM.clientHeight,
    }),
    write: ({ above, below, right, inlineScrollbar, blockScrollbar }) => {
      cue.style.inset = `0 ${inlineScrollbar}px ${blockScrollbar}px 0`;
      cue.style.backgroundSize = [
        `100% ${above ? '0.5rem' : '0'}`,
        `100% ${below ? '0.5rem' : '0'}`,
        `${right ? '0.75rem' : '0'} 100%`,
      ].join(', ');
    },
  });
}

/** Create a CodeMirror editor in `options.parent`. */
export function createCodeEditor(options: CodeEditorOptions): CodeEditorHandle {
  const { classPrefix } = options;
  const language = new Compartment();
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
        diagnosticExtensions(classPrefix),
        EditorView.editorAttributes.compute(['doc'], (state): Record<string, string> =>
          state.doc.lines < 2 ? { class: `${classPrefix}__cm--single-line` } : {},
        ),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        language.of(options.language),
        syntaxHighlighting(highlightStyle),
        // Added extensions come first, so their key bindings win over the defaults.
        dynamic.of(dynamicExtensions(options)),
        // Tab is deliberately unbound unless `tabIndents` binds it, so keyboard users can always
        // leave the editor.
        keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap]),
        createTheme(classPrefix),
        swallowMeasureRequests,
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.geometryChanged) showScrollCues(update.view);
          if (!update.docChanged) return;
          if (
            update.transactions.some((transaction) => transaction.annotation(programmaticChange))
          ) {
            return;
          }
          options.onChange(update.state.doc.toString());
        }),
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
  metricsProbe.className = `${classPrefix}__metrics`;
  metricsProbe.setAttribute('aria-hidden', 'true');
  metricsProbe.textContent = '0';
  view.dom.append(metricsProbe);
  const cue = document.createElement('span');
  cue.className = `${classPrefix}__cue`;
  cue.setAttribute('aria-hidden', 'true');
  view.dom.append(cue);
  scrollCues.set(view, cue);
  const onScroll = (): void => showScrollCues(view);
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
  showScrollCues(view);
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
      const change = minimalChange(view.state.doc.toString(), normalizeLineBreaks(text));
      if (change === undefined) return;
      // No selection is given, so CodeMirror carries the caret through the change, and the change
      // stays out of the history, so undo still reverts what the person typed.
      view.dispatch({
        changes: change,
        annotations: [programmaticChange.of(true), Transaction.addToHistory.of(false)],
      });
    },
    setLanguage(next) {
      view.dispatch({ effects: language.reconfigure(next) });
    },
    update(next) {
      view.dispatch({ effects: dynamic.reconfigure(dynamicExtensions(next)) });
    },
    setDiagnostics(diagnostics) {
      view.dispatch({ effects: setDiagnosticsEffect.of(diagnostics) });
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
      view.scrollDOM.removeEventListener('scroll', onScroll);
      view.destroy();
    },
  };
}
