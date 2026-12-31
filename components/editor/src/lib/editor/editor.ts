import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { $inputRule, $prose, $remark, replaceAll } from '@milkdown/kit/utils';
import { Plugin, EditorState as ProseMirrorState, Selection } from 'prosemirror-state';
import {
  createCaretContextPlugin,
  readCaretContext,
  readCaretRect,
  replaceBeforeCaret,
} from './caret-completion.ts';
import { preloadCommandRuntime } from './commands.ts';
import type { DocumentEditHook } from './document-edit-hook.ts';
import { notifySelection } from './editor-selection.ts';
import {
  trimBlankEnds,
  withoutEmptyBlocks,
  type EmptyBlocksOption,
  type ValueComparison,
} from './empty-blocks.ts';
import { createFlankingMarkInputRules } from './flanking-input-rules.ts';
import { createEditorKeymap } from './keymap-plugin.ts';
import { markdownTextSlice, type MarkdownParser } from './markdown-text.ts';
import { preloadLazyPluginRuntime } from './milkdown-plugin-runtime.js';
import { isLiteralAutolink, minimizeEscapes, type MinimalEscapeNode } from './minimal-escapes.ts';
import { createReferenceKeysPlugin, createReferenceSchemaPlugins } from './reference-plugin.ts';
import { resolveReferenceSchemes, type ResolvedReferenceSchemes } from './reference-schemes.ts';
import { imageNodeViews, type RemoteImageOption } from './remote-images.ts';
import { createTemplateCompletionPlugin } from './template-completion-plugin.ts';
import { createTemplateInvalidDecorationPlugin } from './template-invalid-decoration-plugin.ts';
import {
  createPlaceholderConfigurationTransaction,
  createTemplatePlaceholderConfigurationPlugin,
  readPlaceholderConfiguration,
} from './template-placeholder-configuration-plugin.ts';
import {
  resolvePlaceholderConfiguration,
  type PlaceholderEditorConfiguration,
  type ResolvedPlaceholderConfiguration,
} from './template-placeholder-configuration.ts';

import { applyReadonlyAria } from './editor-lifecycle.ts';
import type { EditorConfig, EditorState } from './types.js';
import { DEFAULT_DEBOUNCE_MS } from './types.js';

type EditorBuilder = ReturnType<typeof import('@milkdown/kit/core').Editor.make>;
type MilkdownPluginList =
  import('@milkdown/ctx').MilkdownPlugin | import('@milkdown/ctx').MilkdownPlugin[];

function configureEditor(
  builder: EditorBuilder,
  container: HTMLElement,
  initialContent: string,
  resolvedAriaLabel: string | undefined,
  rootCtx: typeof import('@milkdown/kit/core').rootCtx,
  defaultValueCtx: typeof import('@milkdown/kit/core').defaultValueCtx,
  editorViewOptionsCtx: typeof import('@milkdown/kit/core').editorViewOptionsCtx,
  listItemKeymap: typeof import('@milkdown/kit/preset/commonmark').listItemKeymap,
  tableKeymap: typeof import('@milkdown/kit/preset/gfm').tableKeymap,
  listenerCtx: typeof import('@milkdown/kit/plugin/listener').listenerCtx,
  editorViewCtx: typeof import('@milkdown/kit/core').editorViewCtx,
  listener: typeof import('@milkdown/kit/plugin/listener').listener,
  commonmark: MilkdownPluginList,
  gfm: MilkdownPluginList,
  linkInputRulePlugin: import('@milkdown/ctx').MilkdownPlugin,
  clipboardPlugin: import('@milkdown/ctx').MilkdownPlugin,
  history: MilkdownPluginList,
  placeholderPlugin: import('@milkdown/ctx').MilkdownPlugin,
  keymap: import('@milkdown/ctx').MilkdownPlugin,
  isDestroyed: () => boolean,
  onmarkdownupdated: (markdown: string, previousMarkdown: string) => void,
  onselectionchange?: EditorConfig['onselectionchange'],
): EditorBuilder {
  return builder
    .config((ctx) => {
      ctx.set(rootCtx, container);
      ctx.set(defaultValueCtx, initialContent);
      if (!resolvedAriaLabel) return;
      ctx.update(editorViewOptionsCtx, (previous) => ({
        ...previous,
        attributes: withAriaLabel(previous.attributes ?? {}, resolvedAriaLabel),
      }));
    })
    .config((ctx) => {
      const listenerManager = ctx.get(listenerCtx);
      listenerManager.markdownUpdated((_ctx, markdown, previousMarkdown) =>
        onmarkdownupdated(markdown, previousMarkdown),
      );
      if (!onselectionchange) return;
      listenerManager.selectionUpdated((context, selection) =>
        notifySelection(context, editorViewCtx, isDestroyed, onselectionchange, selection),
      );
      listenerManager.updated((context) =>
        notifySelection(context, editorViewCtx, isDestroyed, onselectionchange),
      );
    })
    .config((ctx) => {
      ctx.update(listItemKeymap.key, (current) => ({
        ...current,
        SinkListItem: { ...current.SinkListItem, shortcuts: 'Mod-]' },
        LiftListItem: { ...current.LiftListItem, shortcuts: 'Mod-[' },
      }));
      ctx.update(tableKeymap.key, (current) => ({
        ...current,
        NextCell: { ...current.NextCell, shortcuts: 'Mod-]' },
        PrevCell: { ...current.PrevCell, shortcuts: 'Mod-[' },
      }));
    })
    .use(commonmark)
    .use(gfm)
    .use(linkInputRulePlugin)
    .use(clipboardPlugin)
    .use(history)
    .use(keymap)
    .use(listener)
    .use(placeholderPlugin);
}

/** The node types `mdast-util-to-markdown` writes as phrasing when a root holds them. */
const PHRASING_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'image',
  'imageReference',
  'inlineCode',
  'link',
  'linkReference',
  'strong',
  'text',
]);

/**
 * Whether any list item under `node` begins with a rule. No item the editor holds does, so this is
 * only an item whose empty first paragraph was left out (`empty-blocks.ts`).
 */
function startsAnItemWithARule(node: {
  type: string;
  children?: readonly { type: string }[];
}): boolean {
  const children = (node.children ?? []) as readonly Parameters<typeof startsAnItemWithARule>[0][];
  if (node.type === 'listItem' && children[0]?.type === 'thematicBreak') return true;
  return children.some(startsAnItemWithARule);
}

/**
 * Write the document as `mdast-util-to-markdown`'s own root handler does, then drop every escape
 * the document parses the same without (`minimal-escapes.ts`). Every serialization goes through the
 * root, so `getMarkdown()`, the change callback and a copy all leave typed text as it was typed.
 */
function installMinimalEscapes(
  ctx: import('@milkdown/ctx').Ctx,
  remarkCtx: typeof import('@milkdown/kit/core').remarkCtx,
  remarkStringifyOptionsCtx: typeof import('@milkdown/kit/core').remarkStringifyOptionsCtx,
): void {
  const parse = (markdown: string): MinimalEscapeNode => ctx.get(remarkCtx).parse(markdown);
  ctx.update(remarkStringifyOptionsCtx, (options) => {
    const handlers: NonNullable<typeof options.handlers> = {
      ...options.handlers,
      root: (node, _parent, state, info) => {
        // A list whose item starts with `***` is given the other marker, whatever its neighbor
        // took, and the two lists become one. `___` asks for no such change.
        if (startsAnItemWithARule(node)) state.options.rule = '_';
        const children: readonly { type: string }[] = node.children;
        const phrasing = children.some((child) => PHRASING_TYPES.has(child.type));
        const markdown = phrasing
          ? state.containerPhrasing(node, info)
          : state.containerFlow(node, info);
        return minimizeEscapes(markdown, parse);
      },
    };
    return { ...options, handlers };
  });
}

/** The parts of a Markdown syntax tree node `literalAutolinksAsText` reads and changes. */
type MarkdownTreeNode = Omit<MinimalEscapeNode, 'children'> & { children?: MarkdownTreeNode[] };

/**
 * Read a bare address as the text it is, as typing it leaves it: GFM's literal autolinks become
 * their text. A bare address read as a link would be written back in angle brackets, so a document
 * set to `https://example.com/a_b` would not send what it was given. An address written in angle
 * brackets or as a link stays a link. Installed only with `bareAddressesAsText`.
 */
function literalAutolinksAsText(node: MarkdownTreeNode, markdown: string): void {
  if (node.children === undefined) return;
  node.children = node.children.flatMap((child) =>
    isLiteralAutolink(child, markdown) ? (child.children ?? []) : [child],
  );
  for (const child of node.children) literalAutolinksAsText(child, markdown);
}

function withAriaLabel(
  attributes:
    | Record<string, string>
    | ((state: import('@milkdown/prose/state').EditorState) => Record<string, string>),
  ariaLabel: string,
): typeof attributes {
  if (typeof attributes === 'function') {
    return (state) => ({ ...attributes(state), 'aria-label': ariaLabel });
  }
  return { ...attributes, 'aria-label': ariaLabel };
}

/**
 * Install the placeholder plugins on every editor. They stay inert until a
 * configuration enables them, so configuration can arrive or change after
 * mount without recreating the editor.
 */
function addOptionalPlugins(
  builder: EditorBuilder,
  initialPlaceholders: ResolvedPlaceholderConfiguration,
  config: Pick<
    EditorConfig,
    'placeholderListboxId' | 'onPlaceholderStatusChange' | 'oncaretcontextchange'
  >,
  referenceSchemes: ResolvedReferenceSchemes,
  plugins: NonNullable<EditorConfig['plugins']>,
): EditorBuilder {
  const { oncaretcontextchange } = config;
  for (const plugin of createReferenceSchemaPlugins(referenceSchemes))
    builder = builder.use(plugin);
  for (const plugin of createReferenceKeysPlugin(referenceSchemes)) builder = builder.use(plugin);
  if (oncaretcontextchange) {
    builder = builder.use(createCaretContextPlugin((context) => oncaretcontextchange(context)));
  }
  builder = builder
    .use(createTemplatePlaceholderConfigurationPlugin(initialPlaceholders))
    .use(
      createTemplateCompletionPlugin({
        ...(config.placeholderListboxId ? { listboxId: config.placeholderListboxId } : {}),
        ...(config.onPlaceholderStatusChange
          ? { onStatusChange: config.onPlaceholderStatusChange }
          : {}),
      }),
    )
    .use(createTemplateInvalidDecorationPlugin(initialPlaceholders));
  for (const plugin of plugins) builder = builder.use(plugin);
  return builder;
}

/**
 * Tracks which document the change callback has already accounted for.
 *
 * Milkdown's listener reports a document change after its own debounce, so a
 * report can arrive after MarkdownEditor already took that document with
 * `flushPendingChange()`, or after `resetDocument()` replaced it. Every
 * document-changing transaction the listener reports advances `version`;
 * `settle()` records the current version, and a later report is stale while
 * no newer transaction has happened.
 */
function createDocumentVersions() {
  let version = 0;
  let settledVersion = -1;
  return {
    /** Record a transaction the Milkdown listener will report. */
    noteTransaction(transaction: { docChanged: boolean; getMeta(key: string): unknown }): void {
      if (transaction.docChanged && transaction.getMeta('addToHistory') !== false) version += 1;
    },
    settle(): void {
      settledVersion = version;
    },
    isSettled(): boolean {
      return version === settledVersion;
    },
  };
}

function createMarkdownChangeHandler(
  isDestroyed: () => boolean,
  isExternalUpdate: () => boolean,
  isSettled: () => boolean,
  timer: { value: ReturnType<typeof setTimeout> | null },
  setPendingInternalChange: (pending: boolean) => void,
  onchange: EditorConfig['onchange'],
  debounceMs: number,
): (markdown: string, previousMarkdown: string) => void {
  return (markdown, previousMarkdown) => {
    if (isDestroyed() || isExternalUpdate() || markdown === previousMarkdown || isSettled()) {
      return;
    }
    if (timer.value) clearTimeout(timer.value);
    timer.value = setTimeout(() => {
      if (isDestroyed()) return;
      setPendingInternalChange(false);
      onchange?.(markdown);
    }, debounceMs);
  };
}

function createEditorKeymapWithCallbacks(
  onlinkshortcut: EditorConfig['onlinkshortcut'],
  onCommentShortcut: EditorConfig['onCommentShortcut'],
) {
  return createEditorKeymap({
    ...(onlinkshortcut ? { onlinkshortcut } : {}),
    ...(onCommentShortcut ? { onCommentShortcut } : {}),
  });
}

/** What reads the browser's selection and changes into a view. */
function isDomReader(value: unknown): value is { flush(): void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'flush' in value &&
    typeof value.flush === 'function'
  );
}

/**
 * How to take in where the caret is now. ProseMirror hears that a click moved it only from
 * `selectionchange`, which a busy page reports after the keys already queued behind the click, so
 * Enter would act on the old selection and delete what it held, such as a picture just dropped.
 * `forceFlush()` does not read it (it only runs a flush already scheduled), and `domObserver` is
 * not in the view's public type, so an upgrade that drops it fails here as the editor is made.
 */
function caretReader(view: EditorState['view']): () => void {
  const observer: unknown = Reflect.get(view, 'domObserver');
  if (!isDomReader(observer)) throw new Error('The editor view cannot read the browser selection');
  return () => observer.flush();
}

/** How long after a focus ProseMirror compares the browser's caret with the one it knows. */
const FOCUS_CHECK_MILLISECONDS = 20;

/** The parts of a view that take a focus, which its public type leaves out. */
type FocusInternals = {
  focused: boolean;
  input: { lastFocus: number };
  domObserver: {
    stop(): void;
    start(): void;
    currentSelection: { eq(selection: unknown): boolean };
  };
  domSelectionRange(): unknown;
};

/** An upgrade that drops one of the parts fails as the editor is made, not at a person's key. */
function hasFocusInternals(view: object): view is FocusInternals {
  const has = (value: unknown, ...names: string[]) =>
    typeof value === 'object' && value !== null && names.every((name) => name in value);
  const observer: unknown = Reflect.get(view, 'domObserver');
  return (
    has(view, 'focused', 'domSelectionRange') &&
    has(Reflect.get(view, 'input'), 'lastFocus') &&
    has(observer, 'stop', 'start', 'currentSelection')
  );
}

/**
 * Keep the caret where the person put it right after the editor took focus. ProseMirror moves it
 * back twice: 20 ms after a focus it writes the caret it knows over the browser's, which on a busy
 * page is one it has not heard of yet, and for 200 ms it takes a caret at the start of the document
 * for the browser's reset on focus and undoes it, a Home included. The first is met by taking the
 * focus here, with a check that reads the browser's caret before it compares, in one task, so no
 * key comes between the two. The second is met by ending that time at the first key.
 */
function caretKeeper(view: EditorState['view'], readCaret: () => void) {
  const internals: object = view;
  if (!hasFocusInternals(internals)) throw new Error('The editor view hides how it takes focus');
  const { input, domObserver } = internals;
  return {
    /** What ProseMirror's own handler does, which then finds the focus taken and sets no check. */
    focused(isDestroyed: () => boolean): void {
      if (internals.focused) return;
      domObserver.stop();
      view.dom.classList.add('ProseMirror-focused');
      domObserver.start();
      internals.focused = true;
      setTimeout(() => {
        if (isDestroyed() || view.composing || !view.hasFocus()) return;
        readCaret();
        // Still another caret than the document's: one the view cannot read, such as none at all.
        if (!domObserver.currentSelection.eq(internals.domSelectionRange())) view.focus();
      }, FOCUS_CHECK_MILLISECONDS);
    },
    keyPressed(): void {
      input.lastFocus = 0;
    },
  };
}

/**
 * Offer Escape to the plugins as ProseMirror would, and leave it alone when none takes it.
 * ProseMirror prevents the default action of every Escape that reaches its own handling, which
 * keeps a `<dialog>` around the editor from ever hearing it (COR-3597). Returning `true` from here
 * skips that handling, so the plugins' handlers are called here, in ProseMirror's order.
 */
function handleEscape(view: EditorState['view'], event: KeyboardEvent): boolean {
  for (const plugin of view.state.plugins) {
    if (plugin.props.handleDOMEvents?.keydown?.call(plugin, view, event)) return true;
    if (event.defaultPrevented) return true;
  }
  if (view.someProp('handleKeyDown', (handle) => handle(view, event))) event.preventDefault();
  return true;
}

/**
 * Read the caret, then offer every keydown to the host before the editor's own handling. A direct
 * view prop is consulted before any plugin's, so the host's hook runs ahead of the keymaps and of
 * the placeholder completion's keys. A key the hook takes has its default action prevented here,
 * because the browser would otherwise act on it (Enter inserts a line break, Tab leaves the
 * editor) with nothing left in the editor to prevent it.
 */
function installKeyHook(
  view: EditorState['view'],
  onbeforekeydown: EditorConfig['onbeforekeydown'],
  isDestroyed: () => boolean,
): void {
  const readCaret = caretReader(view);
  const caret = caretKeeper(view, readCaret);
  view.setProps({
    handleDOMEvents: {
      ...view.props.handleDOMEvents,
      focus: () => {
        if (!isDestroyed()) caret.focused(isDestroyed);
        return false;
      },
      keydown: (editorView, event) => {
        if (isDestroyed()) return false;
        // An input method's keys are left alone, as ProseMirror leaves them.
        const composing = editorView.composing || event.keyCode === 229;
        if (!composing) {
          readCaret();
          caret.keyPressed();
        }
        if (onbeforekeydown?.(event) !== true) {
          if (event.key !== 'Escape' || composing || !editorView.editable) return false;
          return handleEscape(editorView, event);
        }
        event.preventDefault();
        return true;
      },
    },
  });
}

/**
 * Text that arrives in one piece (an input method's commit, dictation, autocorrect, a browser
 * test's fill) is Markdown source, read whole through the editor's own parser as a plain-text paste
 * and `setMarkdown` read it (`markdown-text.ts`), so the three give the same document.
 *
 * It never reaches the input rules, which take a rule matching the end of such a piece as if it
 * matched all of it and throw (`a [b](c)`), dropping what arrived; a direct view prop runs before
 * every plugin's. Text arriving into a block of code, or while an input method composes, is left to
 * the editor; text arriving into inline code, or that the parser cannot read, goes in as it is.
 */
function installOnePieceTextInput(view: EditorState['view'], parse: MarkdownParser): void {
  view.setProps({
    handleTextInput: (editorView, from, to, text) => {
      // One character as a person sees it (an emoji too) is typing, which the input rules take.
      const first = [...new Intl.Segmenter().segment(text)].at(0)?.segment;
      if (first === undefined || first.length === text.length || editorView.composing) return false;
      const { state } = editorView;
      const $from = state.doc.resolve(from);
      if ($from.parent.type.spec.code === true) return false;
      const { storedMarks } = state;
      const marks =
        storedMarks ??
        (from === to ? $from.marks() : ($from.marksAcross(state.doc.resolve(to)) ?? []));
      const slice = markdownTextSlice(state.schema, parse, text, marks, $from.parentOffset > 0);
      if (slice === null) {
        // As it is, the marks waiting at the caret (Code pressed with nothing selected) waiting on.
        const transaction = state.tr.insertText(text, from, to);
        if (storedMarks !== null) transaction.setStoredMarks(storedMarks);
        editorView.dispatch(transaction);
        return true;
      }
      const transaction = state.tr.replaceRange(from, to, slice);
      const end = transaction.doc.resolve(transaction.mapping.map(to));
      editorView.dispatch(transaction.setSelection(Selection.near(end, -1)).scrollIntoView());
      return true;
    },
  });
}

function configureView(
  view: EditorState['view'],
  isDestroyed: () => boolean,
  isExternalUpdate: () => boolean,
  readonly: boolean,
  ariaLabel: string | undefined,
  setPendingInternalChange: (pending: boolean) => void,
  noteTransaction: (transaction: Parameters<EditorState['view']['dispatch']>[0]) => void,
  ondocumentedit: DocumentEditHook['ondocumentedit'],
): void {
  const dispatchTransaction = view.props.dispatchTransaction;
  view.setProps({
    dispatchTransaction: (transaction) => {
      if (dispatchTransaction) dispatchTransaction.call(view, transaction);
      else view.updateState(view.state.apply(transaction));
      noteTransaction(transaction);
      if (transaction.docChanged && !isDestroyed() && !isExternalUpdate()) {
        setPendingInternalChange(true);
        // Heading-id upkeep changes the document outside history and is no one's edit.
        if (transaction.getMeta('addToHistory') !== false) ondocumentedit?.();
      }
    },
  });
  if (readonly) view.setProps({ editable: () => false });
  view.dom.setAttribute('aria-multiline', 'true');
  applyReadonlyAria(view, readonly);
  if (ariaLabel) view.dom.setAttribute('aria-label', ariaLabel);
}

export async function createEditor(
  container: HTMLElement,
  config: EditorConfig = {},
): Promise<EditorState> {
  if (typeof document === 'undefined') {
    throw new Error('createEditor() requires a browser document.');
  }

  const [
    core,
    commonmarkPreset,
    gfmPreset,
    { history },
    { listener, listenerCtx },
    { placeholderPlugin },
    { createClipboardPlugin },
    { createLinkInputRule },
    { markRule },
  ] = await Promise.all([
    import('@milkdown/kit/core'),
    import('@milkdown/kit/preset/commonmark'),
    import('@milkdown/kit/preset/gfm'),
    import('@milkdown/kit/plugin/history'),
    import('@milkdown/kit/plugin/listener'),
    import('./placeholder.js'),
    import('./clipboard.js'),
    import('./link-input-rule.js'),
    import('@milkdown/kit/prose'),
  ]);
  const { Editor, rootCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, parserCtx } = core;
  const { headingIdGenerator, listItemKeymap } = commonmarkPreset;
  const { tableKeymap } = gfmPreset;
  // The presets' star emphasis, strong and strikethrough rules are replaced by ones that open and
  // close where CommonMark would (`flanking-input-rules.ts`).
  const [emphasisStarRule, strongRule, strikethroughRule] = createFlankingMarkInputRules({
    $inputRule,
    markRule,
    emphasisSchema: commonmarkPreset.emphasisSchema,
    strongSchema: commonmarkPreset.strongSchema,
    strikethroughSchema: gfmPreset.strikethroughSchema,
  });
  const commonmark = commonmarkPreset.commonmark.map((plugin) =>
    plugin === commonmarkPreset.emphasisStarInputRule
      ? emphasisStarRule!
      : plugin === commonmarkPreset.strongInputRule
        ? strongRule!
        : plugin,
  );
  const gfm = gfmPreset.gfm.map((plugin) =>
    plugin === gfmPreset.strikethroughInputRule ? strikethroughRule! : plugin,
  );
  await preloadCommandRuntime();
  await preloadLazyPluginRuntime();

  const {
    initialContent = '',
    readonly = false,
    ariaLabel,
    changeDebounceMs = DEFAULT_DEBOUNCE_MS,
    onchange,
    onselectionchange,
    onlinkshortcut,
    onCommentShortcut,
    plugins = [],
    placeholders,
  } = config;
  const resolvedAriaLabel =
    typeof ariaLabel === 'string' && ariaLabel.trim().length > 0 ? ariaLabel.trim() : undefined;

  let isExternalUpdate = false;
  let isDestroyed = false;
  const debounceTimeout = { value: null as ReturnType<typeof setTimeout> | null };
  let hasPendingInternalChange = false;
  const versions = createDocumentVersions();
  const { omitEmptyBlocks } = config as EditorConfig & EmptyBlocksOption;
  /** `document` as `getMarkdown`, a flush and the change callback all write the live one. */
  function written(document: ProseMirrorNode): string {
    const serialize = editor.ctx.get(core.serializerCtx);
    if (!omitEmptyBlocks) return serialize(document);
    const doc = withoutEmptyBlocks(document);
    // The serializer cannot write a document with no blocks at all.
    return doc.childCount === 0 ? '' : trimBlankEnds(serialize(doc));
  }
  const writtenMarkdown = (): string => written(editor.ctx.get(editorViewCtx).state.doc);
  const onmarkdownupdated = createMarkdownChangeHandler(
    () => isDestroyed,
    () => isExternalUpdate,
    () => versions.isSettled(),
    debounceTimeout,
    (pending) => {
      hasPendingInternalChange = pending;
    },
    onchange && ((markdown) => onchange(omitEmptyBlocks ? writtenMarkdown() : markdown)),
    changeDebounceMs,
  );

  const builder = configureEditor(
    Editor.make(),
    container,
    initialContent,
    resolvedAriaLabel,
    rootCtx,
    defaultValueCtx,
    editorViewOptionsCtx,
    listItemKeymap,
    tableKeymap,
    listenerCtx,
    editorViewCtx,
    listener,
    commonmark,
    gfm,
    // Register with the schema that was loaded above. A second dynamic import here
    // yields to another browser task while Milkdown is waiting for the editor state.
    $inputRule((ctx) => createLinkInputRule(ctx.get(core.schemaCtx))),
    $prose((ctx) => createClipboardPlugin(ctx, core)),
    history,
    placeholderPlugin,
    createEditorKeymapWithCallbacks(onlinkshortcut, onCommentShortcut),
    () => isDestroyed,
    onmarkdownupdated,
    onselectionchange,
  );
  // Milkdown handles repeated headings within a document. Keep its slugs in this
  // editor's namespace and reserve its "-#" duplicate suffix.
  const headingPrefix = `editor-heading-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;
  builder.config((ctx) =>
    installMinimalEscapes(ctx, core.remarkCtx, core.remarkStringifyOptionsCtx),
  );
  if (config.bareAddressesAsText === true) {
    builder.use(
      $remark('literalAutolinksAsText', () => () => (tree, file) => {
        literalAutolinksAsText(tree, String(file.value));
      }),
    );
  }
  builder.config((ctx) => {
    ctx.update(headingIdGenerator.key, (slugOf) => (heading) => {
      const slug = slugOf(heading);
      return slug === ''
        ? ''
        : `${headingPrefix}-${slug.replaceAll('%', '%25').replaceAll('#', '%23')}`;
    });
  });
  // A node view given by a plugin is in place when the view first draws the document, so an image
  // in the initial content is held back before any `img` exists.
  const { suppressRemoteImages } = config as EditorConfig & RemoteImageOption;
  if (suppressRemoteImages) {
    builder.use(
      $prose(() => new Plugin({ props: { nodeViews: imageNodeViews(suppressRemoteImages) } })),
    );
  }
  let installedPlaceholders: PlaceholderEditorConfiguration | undefined = placeholders;
  const referenceSchemes = resolveReferenceSchemes(config.referenceSchemes);
  const { oncaretcontextchange, onbeforekeydown } = config;
  const editor = await addOptionalPlugins(
    builder,
    resolvePlaceholderConfiguration(placeholders),
    {
      ...config,
      ...(oncaretcontextchange
        ? {
            oncaretcontextchange: (context) => {
              if (!isDestroyed) oncaretcontextchange(context);
            },
          }
        : {}),
    },
    referenceSchemes,
    plugins,
  ).create();

  const view = editor.ctx.get(editorViewCtx);
  installOnePieceTextInput(view, (markdown) => editor.ctx.get(parserCtx)(markdown));
  installKeyHook(view, onbeforekeydown, () => isDestroyed);

  configureView(
    view,
    () => isDestroyed,
    () => isExternalUpdate,
    readonly,
    resolvedAriaLabel,
    (pending) => {
      hasPendingInternalChange = pending;
    },
    (transaction) => versions.noteTransaction(transaction),
    (config as EditorConfig & DocumentEditHook).ondocumentedit,
  );

  function cancelPendingChange(): void {
    if (debounceTimeout.value) {
      clearTimeout(debounceTimeout.value);
      debounceTimeout.value = null;
    }
    hasPendingInternalChange = false;
  }

  const state: EditorState & ValueComparison = {
    editor,
    view,

    writesAsLiveDocument(content: string) {
      // Newlines at either end are no part of a document, so a value that differs only there
      // needs no parsing, which a long text would feel.
      const bare = (text: string): string => text.replace(/^\n+|\n+$/g, '');
      const live = writtenMarkdown();
      if (bare(content) === bare(live)) return true;
      // A parser that cannot read it leaves the answer to `setMarkdown`.
      try {
        const document = editor.ctx.get(parserCtx)(content);
        return !!document && written(document) === live;
      } catch {
        return false;
      }
    },

    focus(caret) {
      // First, because ProseMirror scrolls only to a caret the browser has in the surface.
      view.focus();
      if (caret === undefined) return;
      const { doc, tr } = view.state;
      const selection = caret === 'end' ? Selection.atEnd(doc) : Selection.atStart(doc);
      view.dispatch(tr.setSelection(selection).scrollIntoView());
    },

    getMarkdown() {
      return writtenMarkdown();
    },

    hasPendingInternalChange() {
      return hasPendingInternalChange;
    },

    getCaretContext() {
      return readCaretContext(view.state);
    },

    getCaretRect() {
      return isDestroyed ? null : readCaretRect(view);
    },

    replaceBeforeCaret(length, replacement) {
      if (isDestroyed) return false;
      return replaceBeforeCaret(view, length, replacement, referenceSchemes);
    },

    setMarkdown(content: string) {
      // Clear any pending debounce to prevent stale callbacks
      if (debounceTimeout.value) {
        clearTimeout(debounceTimeout.value);
        debounceTimeout.value = null;
      }

      hasPendingInternalChange = false;
      isExternalUpdate = true;
      try {
        editor.action(replaceAll(content));
      } finally {
        isExternalUpdate = false;
      }
    },

    flushPendingChange() {
      if (!hasPendingInternalChange) return null;
      cancelPendingChange();
      versions.settle();
      return writtenMarkdown();
    },

    resetDocument(content: string) {
      cancelPendingChange();
      isExternalUpdate = true;
      try {
        const doc = editor.ctx.get(parserCtx)(content);
        if (!doc) return;
        // A fresh state with the same plugins empties the undo history.
        view.updateState(
          ProseMirrorState.create({
            schema: view.state.schema,
            doc,
            plugins: view.state.plugins,
            selection: Selection.atEnd(doc),
          }),
        );
        // The new state starts from the placeholder configuration the editor
        // was created with; reinstall the current one without history.
        view.dispatch(
          createPlaceholderConfigurationTransaction(
            view.state,
            resolvePlaceholderConfiguration(installedPlaceholders),
          ),
        );
      } finally {
        isExternalUpdate = false;
        versions.settle();
      }
    },

    setPlaceholderConfiguration(next: PlaceholderEditorConfiguration | undefined) {
      if (isDestroyed || next === installedPlaceholders) return;
      installedPlaceholders = next;
      const resolved = resolvePlaceholderConfiguration(next);
      if (resolved === readPlaceholderConfiguration(view.state)) return;
      view.dispatch(createPlaceholderConfigurationTransaction(view.state, resolved));
    },

    clearPendingTimers() {
      if (debounceTimeout.value) {
        clearTimeout(debounceTimeout.value);
        debounceTimeout.value = null;
      }
    },

    markDestroyed() {
      isDestroyed = true;
    },
  };

  return state;
}

export { destroyEditor, setEditorReadonly } from './editor-lifecycle.ts';
export { redrawImages } from './remote-images.ts';
