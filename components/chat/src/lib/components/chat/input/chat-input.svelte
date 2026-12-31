<script lang="ts" module>
  import type { Snippet } from 'svelte';
  import type { HTMLFormAttributes } from 'svelte/elements';
  import type { MessageInput } from '../conversation-model.ts';
  import type {
    ChatAttachment,
    ChatAttachmentErrorFormatter,
    ChatAttachmentFailure,
    ChatAttachmentUpload,
  } from './chat-attachment.ts';
  import type { AttachmentKind } from './attachment-kind.ts';
  import type { ChatComposerControlsContext } from './composer-controls.ts';
  import type { ChatComposerFormat, ChatComposerToolbarContext } from './composer-markdown.ts';
  import type { ChatComposerBlockedAction, ChatComposerStatus } from './composer-status.ts';
  import type { ChatLabels } from '../chat-labels.ts';

  export type { ChatAttachment } from './chat-attachment.ts';

  export type ChatInputProps = Omit<HTMLFormAttributes, 'onsubmit' | 'class'> & {
    /** Unique ID for accessibility (required) */
    id: string;
    /** Current markdown content (two-way bindable) */
    value?: string;
    /** Placeholder text */
    placeholder?: string | undefined;
    /**
     * The placeholder while a run is working and the composer takes follow-ups (`sending` with
     * `allowFollowUp`), where what is typed waits for the run. Default `Add another follow-up…`.
     */
    followUpPlaceholder?: string | undefined;
    /** Accessible label passed to the inner message editor */
    composerLabel?: string;
    /**
     * Role for the inner message editor, for overlay patterns such as ARIA comboboxes. Default
     * `textbox`.
     */
    composerRole?: string | undefined;
    /** `aria-expanded` passed to the inner message editor for composer overlays. */
    composerAriaExpanded?: boolean | 'true' | 'false' | undefined;
    /** `aria-controls` passed to the inner message editor for composer overlays. */
    composerAriaControls?: string | undefined;
    /** `aria-activedescendant` passed to the inner message editor for composer overlays. */
    composerAriaActiveDescendant?: string | undefined;
    /** `aria-autocomplete` passed to the inner message editor for composer overlays. */
    composerAriaAutocomplete?: 'none' | 'inline' | 'list' | 'both' | undefined;
    /** Whether the input is disabled */
    disabled?: boolean;
    /**
     * Whether typing and sending are paused by the host. The editor is read-only rather than
     * disabled, so it keeps focus and its text, and takes keys again once this clears.
     */
    paused?: boolean;
    /**
     * A one-line composer for a small surface: the field and Send (or Stop) share one row, with no
     * controls, attachments or formatting, and the hint stays under it. Default `false`.
     */
    compact?: boolean;
    /**
     * Why typing and sending are paused, as muted text beside Send. Shown only while `paused`, and
     * named by Send's `aria-describedby`, so a screen reader hears the reason on the button.
     */
    pausedReason?: string | undefined;
    /**
     * Why Send is off while the editor stays open, such as a conversation whose read was canceled:
     * the person may keep typing, and the reason shows as muted text beside Send, named by Send's
     * `aria-describedby`. No notice is drawn above the composer. A `pausedReason` shown while
     * `paused` takes its place.
     */
    sendDisabledReason?: string | undefined;
    /** Whether a submission is in progress */
    sending?: boolean;
    /**
     * Keep the composer usable while `sending` is `true`, so a follow-up can be
     * submitted during a run. Send stays available and, when `onstop` is
     * provided, Stop is shown beside it instead of replacing it. Default `false`.
     */
    allowFollowUp?: boolean;
    /** Sends follow-ups to the active run. Keeps the normal placeholder and leaves Send beside Stop. */
    liveFollowUps?: boolean;
    /**
     * Whether anything sent now waits, behind a decision such as a tool approval or for a run to
     * finish. While a draft is present, Send reads Queue with the queue icon. Default `false`.
     */
    queueing?: boolean;
    /**
     * Why a send waits, while a tool approval holds the run: the Queue button's tooltip ends with
     * it and its `aria-describedby` points at it.
     */
    queueNote?: string | undefined;
    /** Error message to display */
    error?: string;
    /** Additional CSS class */
    class?: string;

    // Form action support
    /** Form action URL (enables form action mode) */
    action?: string;
    /** Name for the hidden input field (default: 'content') */
    name?: string;

    // Submission behavior
    /** Whether to clear input after submit (default: true). Set to false for error recovery. */
    clearOnSubmit?: boolean;
    /**
     * Set while the host is starting what the message belongs to, such as the conversation its first
     * message opens. Send reads this word with a spinner and is off, and there is no Stop, because
     * nothing is running yet. The text and files stay in the box. Left out, Send is Send.
     */
    starting?: string | undefined;
    /** Keyboard gesture that submits the composer. Default `'enter'`. */
    submitOn?: 'enter' | 'modifier-enter' | 'enter-if-single-line';

    // Attachment configuration
    /** Enable file attachments (default: true) */
    allowAttachments?: boolean;
    /** Maximum file size in bytes (default: 10MB) */
    maxFileSize?: number | undefined;
    /** Accepted MIME types (default: ['image/*']) */
    acceptedTypes?: string[] | undefined;
    /** Plain-text paste length promoted to a reversible attachment. Default `8000`. */
    largePasteThreshold?: number;
    /** Host-overridable attachment and approval-drawer words. */
    labels?: Partial<ChatLabels> | undefined;
    /**
     * Uploads each attached file as soon as it is added. The attachment is `uploading` until the
     * hook settles, then `ready` carrying the hook's reference, or `error`; Send waits for every
     * upload. A file the composer refuses (too large, or a type it does not accept) never reaches
     * the hook. A promoted text paste is sent inline and is not uploaded.
     */
    uploadAttachment?: ChatAttachmentUpload | undefined;
    /** The words shown for an attachment in the `error` state. Defaults to a plain English message. */
    formatAttachmentError?: ChatAttachmentErrorFormatter | undefined;

    // Events
    /** Called when the message is submitted */
    onsubmit?: (message: MessageInput, attachments: ChatAttachment[]) => void;
    /** Called when stop is requested (transforms send button into stop button when sending=true) */
    onstop?: (() => void) | undefined;
    /** Called with the composer's Markdown after an edit in it changes it. */
    onComposerInput?: ((value: string, event?: Event) => void) | undefined;
    /**
     * Called with each keydown in the composer's editor, before its own keys (Enter to send, the
     * formatting shortcuts, the editor's keymaps). Calling `preventDefault()` takes the key.
     */
    onComposerKeyDown?: ((event: KeyboardEvent) => void) | undefined;
    /** Called after pointer or key activity may have moved the composer caret. */
    onComposerSelectionChange?: ((event: Event) => void) | undefined;
    /** Called when focus leaves the composer's editor. */
    onComposerBlur?: ((event: FocusEvent) => void) | undefined;
    /** Called when an attachment is added */
    onAttachmentAdd?: ((attachment: ChatAttachment) => void) | undefined;
    /** Called when an attachment is removed */
    onAttachmentRemove?: ((attachment: ChatAttachment) => void) | undefined;
    /** Called when an attachment fails validation */
    onAttachmentFailure?: ((file: File, error: string) => void) | undefined;

    // Markdown
    /**
     * Show a row of Bold, Italic, Code, Link, and List buttons above the text, with the words of
     * their shortcuts at its right, while the composer has focus. Default `false`.
     */
    formattingToolbar?: boolean;
    /**
     * The line under the composer (a reconnect, queued follow-ups, a note of the host's own), or,
     * with `kind: 'blocked'`, the whole composer: sending is not possible, so one compact row says
     * why in place of the text box and the controls. `offline` and `draft-restored` are drawers
     * above the composer: offline keeps the draft and turns Send off, naming the drawer as the
     * reason; a restored draft says when it is from, with Discard draft.
     */
    status?: ChatComposerStatus | undefined;
    /**
     * The composer is answering a question the run asked: the button reads `Answer` instead of
     * `Send`, and the placeholder is the host's to set. Default `false`.
     */
    answering?: boolean;
    /**
     * The line of help under the composer while no status is showing. Default
     * `Enter to send. Shift and Enter for a new line.` (worded for the `submitOn` gesture);
     * `false` hides it.
     */
    hint?: string | false | undefined;

    // Snippets for extensibility
    /**
     * Controls at the start of the footer, right after the attach button: the host's own selects
     * for the model, effort and permissions. They stay interactive while a run streams. The
     * snippet is told whether the composer is too narrow for them (`folded`), so a host can draw
     * one Settings control in their place; the footer never wraps.
     */
    controls?: Snippet<[ChatComposerControlsContext]> | undefined;
    /**
     * The top row inside the composer's border, above the text: the host's own control for who the
     * message goes to, such as an agent select.
     */
    header?: Snippet | undefined;
    /**
     * A notice about the connection, drawn directly above the composer's own drawers (offline, a
     * restored draft) because the connection is what it affects. Only the composer box shows it;
     * a blocked, archived or read-only bar has no text box to sit by.
     */
    connectionNotice?: Snippet | undefined;
    /** Custom actions area (e.g., additional buttons) beside Send, such as a context meter. */
    actions?: Snippet | undefined;
    /** Toolbar slot at the start of the footer, given a `format` command for the selection. */
    toolbar?: Snippet<[ChatComposerToolbarContext]> | undefined;
  };
</script>

<script lang="ts">
  /**
   * ChatInput is a ChatGPT/Claude-style chat composer.
   *
   * Features:
   * - A rich text editor (MarkdownEditor's engine, loaded when the composer mounts in a browser)
   *   that shows Markdown as formatted content and sends it as Markdown
   * - Keyboard shortcuts: Enter to send, Shift+Enter for a new line; Cmd/Ctrl+B, I, E and
   *   Cmd/Ctrl+Shift+K format the selection
   * - IME-aware: composition input (Japanese/Chinese/Korean) won't trigger send
   * - File attachments (images, code, documents) via paste, drag-drop, or file picker
   * - Blocks whitespace-only submit
   * - Works standalone or with SvelteKit form actions
   *
   * @example
   * ```svelte
   * <ChatInput
   *   id="chat"
   *   bind:value={message}
   *   onsubmit={(msg, attachments) => sendMessage(msg, attachments)}
   * />
   * ```
   */

  import { flushSync, tick, untrack } from 'svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { resolveChatLabels } from '../chat-labels.ts';
  import { useAnnouncer } from '@lostgradient/foundation/utilities/use-announcer.svelte.ts';
  import { createIdFactory, useStableId } from '@lostgradient/foundation/utilities/id-factory.ts';
  import {
    Bold,
    Button,
    Code,
    Info,
    Italic,
    LinkIcon,
    List,
    Paperclip,
    ListOrdered,
    RotateCcw,
    SendHorizontal,
    Square,
    Callout,
    Spinner,
    Tooltip,
    TriangleAlert,
    X,
  } from '@lostgradient/cinder';
  import { composerShortcutFormat } from './composer-markdown.ts';
  // Types only: the engine itself is imported when the composer mounts (see the editor below).
  import type {
    ComposerAnchor,
    ComposerLinkState,
    RichComposer,
  } from '@lostgradient/editor/composer';
  import { composerControlsFold } from './composer-controls.ts';
  import {
    COMPOSER_DISCARD_DRAFT_LABEL,
    composerStatusText,
    isComposerDrawerStatus,
    isComposerNoticeStatus,
  } from './composer-status.ts';
  import {
    COMPOSER_FOLLOW_UP_PLACEHOLDER,
    COMPOSER_RUNNING_LABEL,
    formatRunElapsed,
  } from './composer-run-clock.ts';
  import { deriveAttachmentKind } from './attachment-kind.ts';
  import {
    acceptedKindsText,
    attachmentFailureLine,
    canRetry,
    classifyUploadFailure,
    isRetryableFailure,
    needsAttention,
    typeNotAcceptedText,
  } from './attachment-tile.ts';
  import { formatBytes } from '@lostgradient/foundation/utilities/format-bytes.ts';
  import ChatAttachmentPreview from './chat-attachment-preview.svelte';
  import RetryButton from '../message/retry-button.svelte';

  // Per-instance fallback factory for attachments whose file metadata is unavailable
  // AND as a collision-disambiguation counter when two files share identical metadata.
  const attachmentIdFactory = createIdFactory('attachment');
  // Tracks hash-derived IDs used in this instance so collisions (same name/size/mtime)
  // get a unique suffix rather than a duplicate DOM ID.
  const usedAttachmentIds = new Set<string>();

  /**
   * The width `element` needs to draw every value in it in full: its width with nothing in it
   * squeezed, plus what each value that still ends in an ellipsis is short by (a ghost select caps
   * its value below its text). The style is put back before anything is painted.
   */
  function naturalWidth(element: HTMLElement): number {
    const { flex, inlineSize } = element.style;
    const overflowWidth = element.scrollWidth;
    element.style.flex = 'none';
    element.style.inlineSize = 'max-content';
    let width = Math.max(element.getBoundingClientRect().width, overflowWidth);
    for (const descendant of element.querySelectorAll<HTMLElement>('*')) {
      // A visually hidden element is clipped to a pixel on purpose and draws nothing.
      if (descendant.clientWidth <= 1) continue;
      const shortBy = descendant.scrollWidth - descendant.clientWidth;
      if (shortBy > 1 && getComputedStyle(descendant).textOverflow === 'ellipsis') width += shortBy;
    }
    element.style.flex = flex;
    element.style.inlineSize = inlineSize;
    return width;
  }

  /**
   * The words of the shortcuts, drawn at the right of the toolbar while the composer has focus. Each
   * is its own element, spaced apart, never joined by a separator glyph.
   */
  const FORMATTING_HINTS = ['⌘B bold', '⌘I italic', '⌘E code', '⌘⇧K link'] as const;

  const FORMATTING_BUTTONS = [
    { format: 'bold', label: 'Bold', keyshortcuts: 'Meta+B Control+B', icon: Bold },
    { format: 'italic', label: 'Italic', keyshortcuts: 'Meta+I Control+I', icon: Italic },
    { format: 'code', label: 'Code', keyshortcuts: 'Meta+E Control+E', icon: Code },
    { format: 'link', label: 'Link', keyshortcuts: 'Meta+Shift+K Control+Shift+K', icon: LinkIcon },
    { format: 'list', label: 'List', keyshortcuts: undefined, icon: List },
  ] as const satisfies readonly {
    format: ChatComposerFormat;
    label: string;
    keyshortcuts: string | undefined;
    icon: unknown;
  }[];

  let {
    id,
    value = $bindable(''),
    placeholder = 'Type a message…',
    followUpPlaceholder = COMPOSER_FOLLOW_UP_PLACEHOLDER,
    composerLabel = 'Message',
    composerRole,
    composerAriaExpanded,
    composerAriaControls,
    composerAriaActiveDescendant,
    composerAriaAutocomplete,
    disabled = false,
    paused = false,
    compact = false,
    pausedReason,
    sendDisabledReason,
    sending = false,
    allowFollowUp = false,
    liveFollowUps = false,
    queueing = false,
    queueNote,
    error,
    class: className,
    action,
    name = 'content',
    clearOnSubmit = true,
    starting,
    submitOn = 'enter',
    allowAttachments = true,
    maxFileSize = 10 * 1024 * 1024, // 10MB
    acceptedTypes = [
      'image/*',
      'text/*',
      'application/json',
      'application/pdf',
      'application/javascript',
      'application/typescript',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      // Keep in sync with CODE_MIME_TYPES in attachment-kind.ts
      'application/x-sh',
      'application/sql',
      'application/toml',
    ],
    largePasteThreshold = 8_000,
    labels: labelOverrides,
    uploadAttachment,
    formatAttachmentError,
    onsubmit,
    onstop,
    onComposerInput,
    onComposerKeyDown,
    onComposerSelectionChange,
    onComposerBlur,
    onAttachmentAdd,
    onAttachmentRemove,
    onAttachmentFailure,
    formattingToolbar = false,
    status,
    answering = false,
    hint,
    controls,
    header,
    connectionNotice,
    actions,
    toolbar,
    ...rest
  }: ChatInputProps = $props();

  const labels = $derived(resolveChatLabels(labelOverrides));

  const resolvedComposerLabel = $derived(composerLabel.trim() || 'Message');

  const statusText = $derived(status ? composerStatusText(status) : undefined);
  /** A status drawn as a drawer above the composer (offline, a restored draft), not the line. */
  const drawerStatus = $derived(isComposerDrawerStatus(status) ? status : undefined);
  /** The browser has no connection: the draft stays, and Send waits for it to come back. */
  const offline = $derived(status?.kind === 'offline');
  /** The tone one composer notice paints: offline is a warning, the rest say their own. */
  const drawerTone = $derived<'neutral' | 'info' | 'warning' | 'danger'>(
    drawerStatus?.kind === 'offline' || drawerStatus?.kind === 'reconnecting'
      ? 'warning'
      : drawerStatus?.kind === 'drawer-notice'
        ? (drawerStatus.tone ?? 'neutral')
        : 'neutral',
  );
  const toolbarContext: ChatComposerToolbarContext = { format: applyFormat };

  const showSendingSpinner = $derived((sending && !allowFollowUp) || starting !== undefined);
  // While a run works and the composer takes follow-ups, the placeholder says what typing does now.
  const resolvedPlaceholder = $derived(
    sending && allowFollowUp && !liveFollowUps && !answering && starting === undefined
      ? followUpPlaceholder
      : placeholder,
  );

  // The run toolbar's clock: how long the run has been working, from when `sending` turned on.
  let runStartedAt = $state<number | undefined>(undefined);
  let runNow = $state(0);
  $effect(() => {
    if (!sending || starting !== undefined) {
      runStartedAt = undefined;
      return undefined;
    }
    const startedAt = Date.now();
    runStartedAt = startedAt;
    runNow = startedAt;
    const timer = setInterval(() => {
      runNow = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });
  const runElapsed = $derived(
    runStartedAt === undefined ? undefined : formatRunElapsed(runNow - runStartedAt),
  );
  const sendBlocked = $derived(
    (sending && !allowFollowUp) ||
      starting !== undefined ||
      sendDisabledReason !== undefined ||
      (drawerStatus?.kind === 'drawer-notice' && drawerStatus.sendDisabledReason !== undefined),
  );
  // Names the key the composer's `submitOn` actually listens for, so a
  // modifier-enter composer never announces a bare Enter.
  const followUpInstruction = $derived.by(() => {
    if (submitOn === 'modifier-enter')
      return 'Press Command+Enter or Control+Enter to send a follow-up.';
    if (submitOn === 'enter-if-single-line')
      return value.includes('\n')
        ? 'This message has multiple lines. Use the send button to send a follow-up.'
        : 'Press Enter to send a single-line follow-up.';
    return 'Press Enter to send a follow-up.';
  });

  // Refs
  let sendButtonRef = $state<HTMLElement | null>(null);
  let stopButtonRef = $state<HTMLElement | null>(null);
  let formElement = $state<HTMLFormElement | null>(null);
  let fileInputRef = $state<HTMLInputElement | null>(null);

  // =========================================================================
  // The editor
  // =========================================================================

  /** Where the editor mounts; it holds the row's height and the placeholder until then. */
  let editorHost = $state<HTMLDivElement | null>(null);
  /** The mounted editor, once its engine has loaded in the browser. */
  let composer = $state.raw<RichComposer | null>(null);
  /** The loaded engine module, for the link popover it draws. */
  let richComposerModule = $state.raw<typeof import('@lostgradient/editor/composer') | null>(null);
  /** A focus request made before the editor was ready, applied once it is. */
  let focusWhenReady = false;
  /** The Markdown the editor last held, to tell the host's changes of `value` from its own. */
  let editorMarkdown: string | undefined;
  /** Set while `value` is written into the editor, so that write is not read back as typing. */
  let writingValue = false;

  // The engine is imported here, when the composer mounts in a browser, never by the module: a
  // server render and Chat's entry module do not load Milkdown or ProseMirror.
  $effect(() => {
    const host = editorHost;
    if (host === null) return undefined;
    let disposed = false;
    let mounted: RichComposer | null = null;
    void import('@lostgradient/editor/composer')
      .then(async (module) => {
        if (disposed) return undefined;
        const created = await module.createRichComposer(host, {
          markdown: untrack(() => value),
          label: untrack(() => resolvedComposerLabel),
          readonly: untrack(() => boxDisabled || paused),
          onChange: handleEditorChange,
          onKeyDown: handleEditorKeyDown,
          onPaste: handleEditorPaste,
        });
        if (disposed) {
          await created.destroy();
          return undefined;
        }
        mounted = created;
        editorMarkdown = created.getMarkdown();
        richComposerModule = module;
        composer = created;
        if (focusWhenReady) {
          focusWhenReady = false;
          created.focus();
        }
        return undefined;
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        abandonFocusRequest();
        console.error('The composer editor failed to load.', cause);
      });
    return () => {
      disposed = true;
      composer = null;
      const editor = mounted;
      mounted = null;
      if (editor !== null) void editor.destroy();
    };
  });

  // The host's value (a draft, a prefill, a clear, `setValue`) goes into the editor, including one
  // set before the editor was ready.
  $effect(() => {
    const next = value;
    const editor = composer;
    if (editor === null || next === editorMarkdown) return;
    untrack(() => writeValue(editor, next));
  });

  function writeValue(editor: RichComposer, next: string): void {
    if (next === editor.getMarkdown()) {
      editorMarkdown = next;
      return;
    }
    writingValue = true;
    try {
      editor.setMarkdown(next);
    } finally {
      writingValue = false;
    }
    editorMarkdown = next;
  }

  function handleEditorChange(): void {
    const editor = composer;
    if (writingValue || editor === null) return;
    const next = editor.getMarkdown();
    editorMarkdown = next;
    if (next === value) return;
    omittedAttachmentStatus = undefined;
    value = next;
    onComposerInput?.(next);
  }

  $effect(() => {
    composer?.setReadonly(boxDisabled || paused);
  });

  // The editor's role and state, on the element that takes focus and keys.
  $effect(() => {
    const element = composer?.element;
    if (element === undefined) return;
    const role = composerRole ?? 'textbox';
    // A combobox supports neither `aria-multiline` nor `aria-placeholder`: a host that makes the
    // editor one (a slash menu) gives both up, and the placeholder is still drawn.
    const textbox = role !== 'combobox';
    const attributes: Record<string, string | undefined> = {
      id: `${id}-editor`,
      role,
      'aria-label': resolvedComposerLabel,
      'aria-multiline': textbox ? 'true' : undefined,
      'aria-disabled': boxDisabled ? 'true' : undefined,
      'aria-describedby': shortcutDescriptionId,
      'aria-placeholder': textbox ? resolvedPlaceholder || undefined : undefined,
      'aria-expanded':
        composerAriaExpanded === undefined ? undefined : String(composerAriaExpanded),
      'aria-controls': composerAriaControls,
      'aria-activedescendant': composerAriaActiveDescendant,
      'aria-autocomplete': composerAriaAutocomplete,
      // A paused editor is read-only and keeps focus; a disabled one leaves the tab order.
      tabindex: boxDisabled ? undefined : '0',
    };
    for (const [attribute, attributeValue] of Object.entries(attributes)) {
      if (attributeValue === undefined) element.removeAttribute(attribute);
      else element.setAttribute(attribute, attributeValue);
    }
  });

  $effect(() => {
    const element = composer?.element;
    if (element === undefined) return undefined;
    const selectionChange = (event: Event): void => onComposerSelectionChange?.(event);
    const blur = (event: FocusEvent): void => onComposerBlur?.(event);
    element.addEventListener('pointerup', selectionChange);
    element.addEventListener('keyup', selectionChange);
    element.addEventListener('blur', blur);
    return () => {
      element.removeEventListener('pointerup', selectionChange);
      element.removeEventListener('keyup', selectionChange);
      element.removeEventListener('blur', blur);
    };
  });

  /** Focus the editor now, or as soon as it is ready. */
  function focusEditor(caret?: 'end'): void {
    if (composer !== null) {
      composer.focus(caret);
      return;
    }
    focusWhenReady = true;
    // The focus lands when the engine has loaded, and the formatting row opens with it. Opening
    // the row now, when the focus is asked for, gives the composer the box it will have once the
    // editor is there: a composer centered in its surface would otherwise move up by half the
    // row's height, after the first paint, when the editor mounts.
    if (formattingToolbar) formattingOpen = true;
  }

  /** Gives up a focus request that will never land (the engine failed to load), and its row. */
  function abandonFocusRequest(): void {
    focusWhenReady = false;
    if (!formElement?.contains(document.activeElement)) formattingOpen = false;
  }

  /** Whether `target` is the editor or inside it. */
  function isEditorTarget(target: EventTarget | null): boolean {
    return target instanceof Node && editorHost?.contains(target) === true;
  }

  // Whether the host's controls fold into one: below the fold width of the composer's own width,
  // so a docked side panel and a phone fold them alike, and at any width when their values in full
  // do not fit beside the meter and Send, so a desktop composer never shows them cut to stubs. A
  // composer that cannot measure (no ResizeObserver) draws the full row.
  let folded = $state(false);
  let footerLeftElement = $state<HTMLDivElement | null>(null);
  $effect(() => {
    const element = formElement;
    const footerLeft = footerLeftElement;
    // With only the screen reader shortcut in this row, there is nothing to fold.
    if (!allowAttachments && !toolbar && !controls) {
      folded = false;
      return;
    }
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const remInPixels =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    // The width the unfolded row needed, kept while it is folded, when it cannot be measured.
    let neededWidth: number | undefined;
    let disposed = false;
    const measure = (): void => {
      if (disposed) return;
      const availableWidth = footerLeft?.getBoundingClientRect().width ?? 0;
      if (footerLeft !== null && !untrack(() => folded)) {
        neededWidth = naturalWidth(footerLeft);
      }
      const next = composerControlsFold({
        composerWidth: element.getBoundingClientRect().width,
        remInPixels,
        availableWidth,
        neededWidth,
      });
      if (next === untrack(() => folded)) return;
      folded = next;
      // Unfolded again: measure the full row once it is drawn, before it is painted.
      if (!next) void tick().then(measure);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (footerLeft !== null) observer.observe(footerLeft);
    // A value the host's controls load or change alters what they need without resizing anything.
    const mutations = new MutationObserver(measure);
    if (footerLeft !== null) {
      mutations.observe(footerLeft, { childList: true, subtree: true, characterData: true });
    }
    return () => {
      disposed = true;
      observer.disconnect();
      mutations.disconnect();
    };
  });
  const controlsContext = $derived<ChatComposerControlsContext>({ folded });

  // The formatting row opens when the box or the row itself takes focus and stays open while focus
  // is anywhere in the composer. A control elsewhere in the composer (the host's agent select above
  // the box, its Model and Permissions selects under it) taking focus does not open it: the row's
  // height would move that control between the press and the release of a click, and the click would
  // be lost, most of all in a composer centered in its surface.
  let formattingOpen = $state(false);
  // True once the component runs in a browser and has mounted.
  let scripted = $state(false);
  $effect(() => {
    scripted = true;
  });
  function handleFocusIn(event: FocusEvent): void {
    const target = event.target;
    if (
      isEditorTarget(target) ||
      (target instanceof Element && target.closest('.chat-input-toolbar'))
    ) {
      formattingOpen = true;
    }
  }
  // A press that takes focus out of the composer closes the row, which gives its height back to the
  // page: whatever sits above the composer in a docked transcript (an approval's Approve, a link)
  // moves down between the press and the release, and the click is lost. So while a press is still
  // down the row closes once the press is over, after the click it makes has been delivered.
  let pressing = false;
  let closeAfterPress = false;
  function handleFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && formElement?.contains(next)) return;
    if (pressing) closeAfterPress = true;
    else formattingOpen = false;
  }
  $effect(() => {
    if (!formattingToolbar) return undefined;
    const press = (): void => {
      pressing = true;
    };
    const release = (): void => {
      pressing = false;
      if (!closeAfterPress) return;
      closeAfterPress = false;
      // The click follows the release in the same task; this runs after it.
      setTimeout(() => {
        if (!formElement?.contains(document.activeElement)) formattingOpen = false;
      }, 0);
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
    };
  });

  // Internal state
  let attachments = $state<ChatAttachment[]>([]);
  /** The visible confirmation after a text message omitted failed attachment files. */
  let omittedAttachmentStatus = $state<string | undefined>(undefined);
  let isDragOver = $state(false);
  let dragEnterDepth = 0;
  let isComposing = $state(false);

  // Screen reader announcements
  const announcer = useAnnouncer();

  // The visible status line is not a live region (one mounted with its text
  // is not reliably read), so a change is announced through the composer's.
  let announcedStatusText: string | undefined;
  /** Whether focus is moving to the status's own words, which reads them. */
  let statusReadByFocus = false;
  $effect(() => {
    const text = statusText;
    if (text === announcedStatusText) return;
    announcedStatusText = text;
    if (text !== undefined && !statusReadByFocus) untrack(() => announcer.announce(text));
  });

  // Derived state
  const errorId = $derived(`${id}-error`);
  const shortcutDescriptionId = $derived(`${id}-shortcut-description`);
  const queueNoteId = $derived(`${id}-queue-note`);
  const pausedReasonId = $derived(`${id}-paused-reason`);
  const drawerId = $derived(`${id}-drawer`);
  const drawerReasonId = $derived(`${drawerId}-reason`);
  const attachmentReasonId = $derived(`${id}-attachment-reason`);
  const attachmentListId = $derived(`${id}-attachments`);
  /**
   * The reason Send is off, beside Send: the host paused the composer and said why, or Send alone is
   * off (`sendDisabledReason`) while typing goes on.
   */
  const shownPausedReason = $derived(
    paused && pausedReason ? pausedReason : sendDisabledReason || undefined,
  );
  const isWhitespaceOnly = $derived(value.trim().length === 0);
  const hasPendingAttachments = $derived(
    attachments.some((a) => a.status === 'pending' || a.status === 'uploading'),
  );
  /** The files that block Send until each is retried or removed. */
  const attentionCount = $derived(attachments.filter(needsAttention).length);
  // With several failed files, the person can pick one to read why it failed: the line under the
  // strip then speaks of that file alone. The pick lapses once its file is no longer failed, or only
  // one file is left that failed.
  let pickedFailureId = $state<string | undefined>(undefined);
  $effect(() => {
    if (pickedFailureId === undefined) return;
    const failed = attachments.filter(needsAttention);
    if (failed.length < 2 || !failed.some((entry) => entry.id === pickedFailureId)) {
      pickedFailureId = undefined;
    }
  });
  /** The one line under the strip while a failure blocks Send, before it is put in words. */
  const failureLine = $derived(attachmentFailureLine(attachments, pickedFailureId));
  const failureLineText = $derived.by((): string | undefined => {
    if (failureLine === undefined) return undefined;
    // What one refused file is told to attach instead: what the composer took when it refused the
    // file, from the host's accept list when it gives one, so the words keep to what was true then.
    const acceptedFor = (kept: readonly string[] | undefined) =>
      acceptedKindsText(kept ?? acceptedTypes);
    if (failureLine.type === 'many') {
      // One short sentence for each kind of reason: a shared reason reads as that one sentence.
      return failureLine.reasons
        .map(({ kind, count, maxFileSize: limit }) => {
          if (kind === 'network') return labels.attachmentFailureNetworkMany(count);
          if (kind === 'unsupported-type') return labels.attachmentFailureUnsupportedMany(count);
          if (kind === 'unknown') return labels.attachmentFailureUnknownMany(count);
          return labels.attachmentFailureTooLargeMany(
            count,
            limit === undefined ? undefined : formatBytes(limit),
          );
        })
        .join(' ');
    }
    const { attachment, kind } = failureLine;
    const fileName = attachment.file.name;
    if (kind === 'network') return labels.attachmentFailureNetwork(fileName);
    if (kind === 'unsupported-type') {
      return labels.attachmentFailureUnsupported(fileName, acceptedFor(attachment.acceptedTypes));
    }
    if (kind === 'unknown') return labels.attachmentFailureUnknown(fileName);
    return labels.attachmentFailureTooLarge(
      fileName,
      attachment.maxFileSize === undefined ? undefined : formatBytes(attachment.maxFileSize),
    );
  });
  /**
   * The line's words around the file's name, so the name can be drawn as the thing it is and not as
   * prose: the same face as the chip above it, on one line, shortening before the sentence wraps.
   * A host's own label that leaves the name out is drawn as plain words.
   */
  const failureLineParts = $derived.by(
    (): { before: string; name: string; after: string } | undefined => {
      if (failureLineText === undefined || failureLine === undefined) return undefined;
      if (failureLine.type === 'many') return undefined;
      const fileName = failureLine.attachment.file.name;
      const at = fileName === '' ? -1 : failureLineText.indexOf(fileName);
      if (at === -1) return undefined;
      return {
        before: failureLineText.slice(0, at),
        name: fileName,
        after: failureLineText.slice(at + fileName.length),
      };
    },
  );
  const failureLineActionLabel = $derived(
    failureLine === undefined
      ? undefined
      : failureLine.action === 'retry'
        ? labels.retryAttachment
        : failureLine.action === 'remove'
          ? labels.removeAttachment
          : failureLine.action === 'retry-all'
            ? labels.retryAllAttachments
            : failureLine.action === 'retry-some'
              ? labels.retryAttachments(failureLine.retryable)
              : labels.removeAllFailedAttachments,
  );
  // The line is announced through the composer's live region when it appears or changes, as the
  // status line is: it is not a live region itself, and a file's failure is told once, here.
  let announcedFailureText: string | undefined;
  $effect(() => {
    const text = failureLineText;
    if (text === announcedFailureText) return;
    announcedFailureText = text;
    if (text !== undefined) untrack(() => announcer.announce(text));
  });
  const hasReadyPromotedPaste = $derived(
    attachments.some(
      (attachment) =>
        attachment.status === 'ready' &&
        attachment.restoreText !== undefined &&
        attachment.restoreText.trim().length > 0,
    ),
  );
  const hasReadyAttachments = $derived(
    attachments.some((attachment) => attachment.status === 'ready' && !attachment.restoreText),
  );
  // Allow submit when text or a ready attachment is present. Block only while an attachment is
  // still pending or uploading. A failed attachment remains visible with its recovery action, but
  // is omitted from the submitted message so a person can still send the text they wrote.
  const canSubmit = $derived(
    (!isWhitespaceOnly || hasReadyAttachments || hasReadyPromotedPaste) &&
      !disabled &&
      !paused &&
      !offline &&
      !sendBlocked &&
      !hasPendingAttachments,
  );
  // With a draft in the box and a decision ahead of it, Send says what will happen to the draft.
  const queued = $derived(queueing && !answering && canSubmit);
  const sendTooltipText = $derived.by(() => {
    if (starting !== undefined) return starting;
    if (offline) return labels.sendOffline;
    if (hasPendingAttachments) return labels.waitForAttachments;
    if (showStopButton) return labels.stopGenerating;
    if (isWhitespaceOnly && !hasReadyAttachments && !hasReadyPromotedPaste) {
      return answering ? labels.typeAnswer : labels.addMessageOrAttachment;
    }
    if (queued) {
      const shortcut = labels.queueShortcut(
        submitOn === 'modifier-enter' ? 'Command or Control + Enter' : 'Enter',
      );
      return queueNote === undefined ? shortcut : `${shortcut}. ${queueNote}`;
    }
    if (submitOn === 'modifier-enter') return labels.sendShortcut('Command or Control + Enter');
    if (submitOn === 'enter-if-single-line' && value.includes('\n')) return labels.sendMessage;
    return answering ? labels.answerShortcut : labels.sendShortcut('Enter');
  });
  /** Remembers a button the composer owns, so its tooltip can anchor to it. */
  function holdButton(assign: (element: HTMLElement | null) => void) {
    return (element: Element): (() => void) => {
      assign(element as HTMLElement);
      return () => assign(null);
    };
  }
  // Queued follow-ups put Send beside Stop once a message is typed. Live follow-ups keep both
  // controls in place throughout the run.
  const stopOffered = $derived(sending && onstop !== undefined && starting === undefined);
  const showStopButton = $derived(stopOffered && !(allowFollowUp && (liveFollowUps || canSubmit)));
  const showSideStopButton = $derived(stopOffered && !showStopButton);
  /** Where a Stop the person pressed takes the focus, until the run has ended. */
  let stopLeadsTo = $state<'textarea' | 'composer' | undefined>(undefined);
  /**
   * Whether the box takes no text. Once the person has pressed Stop it does again, though the host
   * disables the composer until the run has ended: what they write is a draft, and Send waits.
   */
  const boxDisabled = $derived(disabled && !(stopOffered && stopLeadsTo !== undefined));
  // When the run ends, Stop goes away: the side button unmounts, and the main button turns back into
  // a Send that is disabled while the box is empty. If either held focus, hand focus to Send (or
  // the textarea while Send is disabled) before it goes, so focus is not dropped to the body. While
  // a run is stopping the box takes nothing, and the side button gives way to Stop in Send's place.
  // The same update turns Send and the box on or off, and one that is off takes no focus, so the
  // choice is made after it.
  //
  // A Stop the person pressed doesn't wait for that. One pressed by a key or a mouse leads to the
  // textarea at once, so what they type next is written there and is no shortcut of the page's. A
  // finger or a pen never does, because focus there opens a phone's keyboard: the composer itself
  // holds the focus until it goes elsewhere. A press nothing tells the kind of counts as a finger's.

  /** What went down on Stop last: a key, or the type of a pointer. The click itself needn't say. */
  let stopPress: string | undefined;
  function noteStopPress(event: PointerEvent | KeyboardEvent): void {
    const onStop = event.target instanceof Element && event.target.closest('[data-stop]') !== null;
    stopPress = !onStop ? undefined : 'pointerType' in event ? event.pointerType : 'keyboard';
  }
  async function pressStop(): Promise<void> {
    const target = stopPress === 'keyboard' || stopPress === 'mouse' ? 'textarea' : 'composer';
    stopPress = undefined;
    stopLeadsTo = target;
    onstop?.();
    await tick();
    moveFocusTo(target);
  }
  function moveFocusTo(target: 'textarea' | 'composer'): void {
    if (status?.kind === 'blocked' || isComposerNoticeStatus(status)) return;
    if (target === 'textarea') {
      focusEditor('end');
      return;
    }
    const form = formElement;
    if (form === null) return;
    formattingOpen = false;
    if (document.activeElement === form) return;
    form.tabIndex = -1;
    form.addEventListener('blur', () => form.removeAttribute('tabindex'), { once: true });
    form.focus({ preventScroll: true });
  }
  async function handFocusOn(): Promise<void> {
    const target = stopLeadsTo;
    await tick();
    if (status?.kind === 'blocked' || isComposerNoticeStatus(status)) return;
    // The Stop pressed may be the one that goes, and another take Send's place until the run ends.
    if (target !== undefined) moveFocusTo(target);
    else if (showStopButton) sendButtonRef?.focus();
    else if (sendButtonRef?.hasAttribute('disabled') === false) sendButtonRef.focus();
    else focusEditor();
  }
  $effect.pre(() => {
    const send = untrack(() => sendButtonRef);
    if (!showSideStopButton) {
      const stopButton = untrack(() => stopButtonRef);
      if (stopButton !== null && document.activeElement === stopButton) void handFocusOn();
    }
    if (!showStopButton && send !== null && send.hasAttribute('data-stop')) {
      if (document.activeElement === send && (!canSubmit || untrack(() => stopLeadsTo)))
        void handFocusOn();
    }
    if (!stopOffered) stopLeadsTo = undefined;
  });

  const sendLabel = $derived(
    starting ?? (answering ? labels.answer : queued ? labels.queue : labels.send),
  );
  const sendAccessibleName = $derived(
    showStopButton
      ? labels.stopGenerating
      : starting !== undefined
        ? starting
        : showSendingSpinner
          ? labels.sendingMessage
          : answering
            ? labels.answer
            : queued
              ? labels.queueMessage
              : labels.sendMessage,
  );
  const sendButtonIconOnly = $derived(showStopButton || showSendingSpinner || queued || !answering);
  const hintText = $derived.by(() => {
    if (hint === false) return undefined;
    if (hint !== undefined) return hint;
    if (submitOn === 'modifier-enter') {
      return labels.modifierEnterHint;
    }
    return labels.enterHint;
  });
  /** Marks the default hint, which names keys, so a touch-only device leaves it out. */
  const keyboardHint = $derived(hint === undefined ? '' : undefined);
  const blocked = $derived(status?.kind === 'blocked' ? status : undefined);
  /** The neutral bar that replaces the composer for an archived or a read-only chat. */
  const notice = $derived(isComposerNoticeStatus(status) ? status : undefined);
  let blockedElement = $state<HTMLDivElement | null>(null);
  // The blocked row replaces the form, and with it whatever in it held focus. Focus goes to the
  // row's reason, so that it is not dropped to the body, and never to a button: the person may
  // still be typing, and the Enter meant for the message would press it.
  $effect.pre(() => {
    // Focus on the reason reads it out, so the live region then leaves it out.
    statusReadByFocus =
      blocked !== undefined &&
      untrack(() => formElement)?.contains(document.activeElement) === true;
    if (statusReadByFocus) void focusBlockedRow();
  });
  async function focusBlockedRow(): Promise<void> {
    await tick();
    blockedElement?.querySelector<HTMLElement>('.chat-input-blocked-reason')?.focus();
  }
  /** Drops what the person goes on typing, so that no letter is a shortcut of the page's. */
  function dropTyping(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' || event.key.length === 1) event.preventDefault();
  }
  let noticeLabelRef = $state<HTMLButtonElement | null>(null);
  // Whether the bar's actions took a row of their own under the words. CSS cannot see a flex wrap,
  // and the bar's ink insets differ by it: on one row the buttons set the height and the words are
  // centred on them, wrapped the words' own half-leading must come out of the top inset.
  let noticeElement = $state<HTMLDivElement | null>(null);
  let noticeWrapped = $state(false);
  $effect(() => {
    const bar = noticeElement;
    if (bar === null || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      const wordsBox = bar.querySelector('.chat-input-blocked-message')?.getBoundingClientRect();
      const buttonsBox = bar.querySelector('.chat-input-blocked-actions')?.getBoundingClientRect();
      noticeWrapped =
        wordsBox !== undefined &&
        buttonsBox !== undefined &&
        buttonsBox.top >= wordsBox.bottom - 0.5;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  });
  const noticeHasActions = $derived(
    notice?.kind === 'archived'
      ? notice.newChat !== undefined || notice.unarchive !== undefined
      : notice?.request !== undefined,
  );
  // Send is filled with the accent only while it would send: an empty or held composer leaves it
  // outlined and quiet, and Stop stays outlined.
  const sendVariant = $derived<'primary' | 'secondary'>(
    !showStopButton && canSubmit ? 'primary' : 'secondary',
  );
  /** What Send's `aria-describedby` names besides the shortcut description: each visible reason. */
  const sendReasonIds = $derived([
    ...(offline ? [drawerId] : []),
    ...(drawerStatus?.kind === 'drawer-notice' && drawerStatus.sendDisabledReason !== undefined
      ? [drawerReasonId]
      : []),
    ...(attentionCount > 0 ? [attachmentReasonId] : []),
    ...(shownPausedReason === undefined ? [] : [pausedReasonId]),
    ...(queued && queueNote !== undefined ? [queueNoteId] : []),
  ]);

  function discardRestoredDraft(): void {
    const restored = status?.kind === 'draft-restored' ? status : undefined;
    clear();
    focusEditor();
    restored?.ondiscard?.();
  }

  // Determine if we're in form action mode
  const isFormActionMode = $derived(!!action);

  // =========================================================================
  // Attachment Handling
  // =========================================================================

  function handleSendButtonClick(event: MouseEvent): void {
    if (!showStopButton) return;
    event.preventDefault();
    void pressStop();
  }

  function isValidType(file: File): boolean {
    return acceptedTypes.some((type) => {
      if (type.endsWith('/*')) {
        const category = type.slice(0, -2);
        return file.type.startsWith(category);
      }
      return file.type === type;
    });
  }

  const kindLabel = (kind: AttachmentKind): string =>
    kind === 'image' ? labels.image : kind === 'code' ? labels.codeFile : labels.document;

  /** Names an attachment's file the way the composer keys its rows and its announcements. */
  function newAttachmentId(file: File): string {
    // Derive a stable ID from the file's identity metadata so repeated snapshot
    // renders of the same attachment produce the same DOM ID. Fall back to the
    // per-instance counter when lastModified is absent (e.g. synthetic File objects
    // constructed in tests with lastModified = 0).
    // If two different files hash to the same ID (identical name/size/mtime),
    // append the counter-factory suffix to guarantee document-level uniqueness.
    let attachmentId =
      file.lastModified !== 0
        ? useStableId(`${file.name}\0${file.size}\0${file.lastModified}`)
        : attachmentIdFactory.next();
    if (usedAttachmentIds.has(attachmentId)) {
      attachmentId = `${attachmentId}-${attachmentIdFactory.next()}`;
    }
    usedAttachmentIds.add(attachmentId);
    return attachmentId;
  }

  function describeFailure(failure: ChatAttachmentFailure): string {
    if (formatAttachmentError) return formatAttachmentError(failure);
    if (failure.kind === 'type-not-accepted') {
      return typeNotAcceptedText(failure.acceptedTypes);
    }
    if (failure.kind === 'too-large') {
      return `File exceeds ${Math.round(failure.maxFileSize / (1024 * 1024))}MB limit`;
    }
    return labels.uploadFailed;
  }

  /** Why the composer refuses `file` before reading or uploading it, or `undefined` to take it. */
  function refusalOf(file: File): ChatAttachmentFailure | undefined {
    if (!isValidType(file)) {
      return { kind: 'type-not-accepted', file, acceptedTypes };
    }
    if (file.size > maxFileSize) return { kind: 'too-large', file, maxFileSize };
    return undefined;
  }

  /** What a refusal is, as the attachment keeps it: the kind that words it, and the limit. */
  function refusalDetails(
    refusal: ChatAttachmentFailure,
  ): Pick<ChatAttachment, 'failureKind' | 'maxFileSize' | 'acceptedTypes'> {
    if (refusal.kind === 'too-large') {
      return { failureKind: 'too-large', maxFileSize: refusal.maxFileSize };
    }
    return { failureKind: 'unsupported-type', acceptedTypes };
  }

  /** `attachment` as an `error` row: its upload reference is dropped, so it can never be sent. */
  function refused(
    attachment: ChatAttachment,
    message: string,
    refusal: ChatAttachmentFailure,
  ): ChatAttachment {
    const { reference: _reference, progress: _progress, ...others } = attachment;
    return { ...others, status: 'error', error: message, ...refusalDetails(refusal) };
  }

  /**
   * The limits are the host's to change after files are in the composer (it changes the agent a
   * person writes to, and the agent's model decides what it takes). A file the new limits refuse
   * is stopped, shown as an `error` row with the reason, and never sent, as one refused when it
   * was added is. A file the limits still take is left alone.
   */
  $effect(() => {
    // Only a change to the limits runs this; the attachments are read without being tracked.
    void acceptedTypes;
    void maxFileSize;
    untrack(() => {
      for (const attachment of attachments) {
        if (attachment.status === 'error' || attachment.restoreText !== undefined) continue;
        const refusal = refusalOf(attachment.file);
        if (refusal === undefined) continue;
        abortUploads([attachment.id]);
        const message = describeFailure(refusal);
        attachments = attachments.map((entry) =>
          entry.id === attachment.id ? refused(entry, message, refusal) : entry,
        );
        onAttachmentFailure?.(attachment.file, message);
      }
    });
  });

  function addAttachment(
    file: File,
    restoreText: string | undefined = undefined,
  ): ChatAttachment | null {
    const refusal = refusalOf(file);
    if (refusal) {
      const message = describeFailure(refusal);
      onAttachmentFailure?.(file, message);
      // A promoted paste that is refused simply pastes as text. A file the person chose is shown
      // as an error row, so they see which one was left out and why.
      if (restoreText === undefined) {
        const kind = deriveAttachmentKind(file.type);
        attachments = [
          ...attachments,
          {
            id: newAttachmentId(file),
            file,
            previewUrl: URL.createObjectURL(file),
            kind,
            status: 'error',
            error: message,
            ...refusalDetails(refusal),
          },
        ];
      }
      return null;
    }

    const kind = deriveAttachmentKind(file.type);
    const uploads = uploadAttachment !== undefined && restoreText === undefined;

    const attachment: ChatAttachment = {
      id: newAttachmentId(file),
      file,
      previewUrl: URL.createObjectURL(file),
      kind,
      status: uploads
        ? 'uploading'
        : kind === 'code' && restoreText === undefined
          ? 'pending'
          : 'ready',
      ...(restoreText === undefined ? {} : { textContent: restoreText }),
      ...(restoreText === undefined ? {} : { restoreText }),
    };

    attachments = [...attachments, attachment];
    onAttachmentAdd?.(attachment);
    announcer.announce(`${kindLabel(kind)} attached: ${file.name}`);

    if (uploads) {
      startUpload(attachment, uploadAttachment);
      return attachment;
    }

    // Fire-and-forget text extraction for code files
    if (kind === 'code' && restoreText === undefined) {
      void file.text().then(
        (text) => {
          attachments = attachments.map((a) =>
            a.id === attachment.id ? { ...a, textContent: text, status: 'ready' as const } : a,
          );
          return undefined;
        },
        () => {
          attachments = attachments.map((a) =>
            a.id === attachment.id
              ? {
                  ...a,
                  status: 'error' as const,
                  error: 'Failed to read file',
                  failureKind: 'unknown' as const,
                }
              : a,
          );
          return undefined;
        },
      );
    }
    return attachment;
  }

  /** The uploads still going, by attachment, so removing an attachment can stop its upload. */
  const uploadControllers = new Map<string, AbortController>();

  function startUpload(attachment: ChatAttachment, upload: ChatAttachmentUpload): void {
    const controller = new AbortController();
    uploadControllers.set(attachment.id, controller);
    const settle = (changes: Partial<ChatAttachment>): void => {
      // An attachment removed or cleared meanwhile is gone, and what the upload answers is moot.
      if (controller.signal.aborted) return;
      attachments = attachments.map((a) => (a.id === attachment.id ? { ...a, ...changes } : a));
    };
    void (async () => {
      try {
        const reference = await upload(attachment.file, {
          signal: controller.signal,
          onProgress: (fraction) => {
            if (controller.signal.aborted || !Number.isFinite(fraction)) return;
            settle({ progress: Math.min(1, Math.max(0, fraction)) });
          },
        });
        settle({ status: 'ready', reference });
        if (!controller.signal.aborted) announcer.announce(`${attachment.file.name} is ready`);
      } catch (failure) {
        // Removing the attachment aborts the upload, and the rejection that follows is not a failure.
        if (controller.signal.aborted) return;
        const message = describeFailure({
          kind: 'upload-failed',
          file: attachment.file,
          error: failure,
        });
        const { kind, maxFileSize: limit } = classifyUploadFailure(failure);
        settle({
          status: 'error',
          error: message,
          failureKind: kind,
          ...(limit === undefined ? {} : { maxFileSize: limit }),
          ...(kind === 'unsupported-type' ? { acceptedTypes } : {}),
          retryable: isRetryableFailure(kind),
        });
      } finally {
        uploadControllers.delete(attachment.id);
      }
    })();
  }

  /** Uploads a failed attachment again, as it was first uploaded. */
  function retryAttachment(attachmentId: string): boolean {
    const upload = uploadAttachment;
    const attachment = attachments.find((entry) => entry.id === attachmentId);
    if (upload === undefined || attachment === undefined || !canRetry(attachment)) return false;
    const {
      error: _error,
      progress: _progress,
      retryable: _retryable,
      reference: _reference,
      failureKind: _failureKind,
      maxFileSize: _maxFileSize,
      acceptedTypes: _acceptedTypes,
      ...others
    } = attachment;
    const retrying: ChatAttachment = { ...others, status: 'uploading' };
    attachments = attachments.map((entry) => (entry.id === attachmentId ? retrying : entry));
    startUpload(retrying, upload);
    return true;
  }

  /**
   * Retries what the line under the strip offers: one file, or every failed file that can be tried
   * again. The controls that asked go away with the failure, so focus moves to the first retried
   * chip's remove control, which stays.
   */
  async function retryFailed(attachmentIds: readonly string[]): Promise<void> {
    const retried = attachmentIds.filter((attachmentId) => retryAttachment(attachmentId));
    const [first] = retried;
    if (first === undefined) return;
    announcer.announce(
      retried.length === 1
        ? `Retrying ${attachments.find((entry) => entry.id === first)?.file.name ?? ''}`
        : `Retrying ${retried.length} files`,
    );
    await tick();
    removeControlOf(first)?.focus();
  }

  /** Removes the failed files the line under the strip is about, and moves focus on. */
  function removeFailed(attachmentIds: readonly string[]): void {
    const before = attachments.map((entry) => entry.id);
    const removed = new Set(attachmentIds);
    for (const attachmentId of attachmentIds) removeAttachment(attachmentId, { moveFocus: false });
    void focusStripAfterRemoval(before, removed);
  }

  /**
   * What the line's action does, for the failed files it speaks of. With some files that can be
   * tried again and some that cannot, the line has two actions: `retry` tries again the files that
   * can be, and `remove` takes away the rest.
   */
  function runFailureLineAction(part: 'retry' | 'remove' | undefined = undefined): void {
    const line = failureLine;
    if (line === undefined) return;
    const failed = attachments.filter(needsAttention);
    if (line.type === 'one') {
      if (line.action === 'retry') void retryFailed([line.attachment.id]);
      else removeFailed([line.attachment.id]);
    } else if (line.action === 'retry-all' || (line.action === 'retry-some' && part === 'retry')) {
      void retryFailed(failed.filter(canRetry).map((entry) => entry.id));
    } else if (line.action === 'retry-some') {
      removeFailed(failed.filter((entry) => !canRetry(entry)).map((entry) => entry.id));
    } else {
      removeFailed(failed.map((entry) => entry.id));
    }
  }

  /**
   * What activating a failed chip's main area does. One failed file is retried, when it can be.
   * Among several, the chip is picked and the line says why that file failed; activating the picked
   * chip again lets the line speak of them all.
   */
  function chipActivation(attachment: ChatAttachment): (() => void) | undefined {
    if (!needsAttention(attachment)) return undefined;
    if (attachments.filter(needsAttention).length > 1) {
      return () => {
        pickedFailureId = pickedFailureId === attachment.id ? undefined : attachment.id;
      };
    }
    return canRetry(attachment) ? () => void retryFailed([attachment.id]) : undefined;
  }

  function abortUploads(ids?: readonly string[]): void {
    for (const [attachmentId, controller] of uploadControllers) {
      if (ids === undefined || ids.includes(attachmentId)) controller.abort();
    }
  }

  /** The remove control of an attached file's chip, which stays while the chip's other controls go. */
  function removeControlOf(attachmentId: string): HTMLElement | null {
    return (
      formElement?.querySelector<HTMLElement>(
        `[data-attachment-id="${CSS.escape(attachmentId)}"] .chat-input-attachment-remove`,
      ) ?? null
    );
  }

  /**
   * Puts focus back where it can act once the chips it was on are gone: the remove control of the
   * chip that took the first one's place, else the one before it, else the text field. `before` is
   * the strip's order before the removal.
   */
  async function focusStripAfterRemoval(before: readonly string[], removed: ReadonlySet<string>) {
    const first = before.findIndex((entryId) => removed.has(entryId));
    await tick();
    const remaining = before.filter((entryId) => !removed.has(entryId));
    const following = before.slice(first + 1).find((entryId) => !removed.has(entryId));
    const preceding = before
      .slice(0, Math.max(first, 0))
      .findLast((entryId) => !removed.has(entryId));
    const target = following ?? preceding;
    const control =
      target === undefined || !remaining.includes(target) ? null : removeControlOf(target);
    if (control === null) focusEditor();
    else control.focus();
  }

  function removeAttachment(attachmentId: string, options: { moveFocus?: boolean } = {}): void {
    const attachment = attachments.find((a) => a.id === attachmentId);
    if (attachment) {
      const before = attachments.map((entry) => entry.id);
      const held = formElement?.contains(document.activeElement) === true;
      const moveFocus =
        options.moveFocus ??
        (held &&
          document.activeElement
            ?.closest('[data-attachment-id]')
            ?.getAttribute('data-attachment-id') === attachmentId);
      if (moveFocus && attachment.restoreText === undefined) {
        void focusStripAfterRemoval(before, new Set([attachmentId]));
      }
      abortUploads([attachmentId]);
      URL.revokeObjectURL(attachment.previewUrl);
      attachments = attachments.filter((a) => a.id !== attachmentId);
      if (attachment.restoreText) {
        // Back where it was pasted, which the editor has kept through every edit since.
        if (composer === null) {
          value = `${value}${attachment.restoreText}`;
          onComposerInput?.(value);
        } else {
          composer.restoreAt(attachment.id, attachment.restoreText);
        }
      }
      onAttachmentRemove?.(attachment);
      announcer.announce(`${kindLabel(attachment.kind)} removed`);
    }
  }

  function handleFileSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = input.files;
    if (files) {
      Array.from(files).forEach((file) => addAttachment(file));
    }
    // Reset input for re-selection of same file
    input.value = '';
  }

  /** A paste outside the editor, such as with focus on a toolbar button. */
  function handlePaste(event: ClipboardEvent): void {
    // The editor's own pastes reach `handleEditorPaste` first.
    if (isEditorTarget(event.target)) return;
    if (takePaste(event)) event.preventDefault();
  }

  /** A paste in the editor: `true` when it was taken as attachments, so the editor leaves it. */
  function handleEditorPaste(event: ClipboardEvent): boolean {
    return takePaste(event);
  }

  /**
   * Take pasted files, or a plain-text paste over the large-paste threshold, as attachments. The
   * large paste's place is held in the editor, so removing the attachment puts the text back there.
   */
  function takePaste(event: ClipboardEvent): boolean {
    if (!allowAttachments) return false;

    const items = event.clipboardData?.items;
    if (!items) return false;

    // Collect all files from clipboard
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          files.push(file);
        }
      }
    }

    // If we have files, prevent default and let addAttachment handle all validation
    // (including calling onAttachmentFailure for invalid types/sizes)
    if (files.length > 0) {
      files.forEach((file) => addAttachment(file));
      return true;
    }

    const pastedText = event.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length < largePasteThreshold) return false;
    const file = new File([pastedText], 'pasted-text.txt', {
      type: 'text/plain',
      lastModified: 0,
    });
    const attachment = addAttachment(file, pastedText);
    if (attachment === null) return false;
    // The paste replaces the selection, as a paste of the text itself would.
    composer?.holdPosition(attachment.id);
    return true;
  }

  function handleDrop(event: DragEvent): void {
    isDragOver = false;
    dragEnterDepth = 0;

    if (!allowAttachments || !isFileDrag(event)) return;

    // Prevent default (browser opening/downloading the file) and stop propagation
    // only when attachments are enabled and we are actually handling the drop.
    // When attachments are disabled, the event bubbles and the browser's default
    // behavior is preserved. This runs in the capture phase, so a file dropped on the
    // editor never reaches the editor's own drop handling.
    event.preventDefault();
    event.stopPropagation();

    const files = event.dataTransfer?.files;
    if (files) {
      // Let addAttachment handle all validation (type and size)
      Array.from(files).forEach((file) => addAttachment(file));
    }
  }

  function handleDragOver(event: DragEvent): void {
    if (!allowAttachments || !isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    isDragOver = true;
  }

  function handleDragEnter(event: DragEvent): void {
    if (!allowAttachments || !isFileDrag(event)) return;
    event.preventDefault();
    dragEnterDepth += 1;
    isDragOver = true;
  }

  function handleDragLeave(event: DragEvent): void {
    if (!allowAttachments) return;
    dragEnterDepth = Math.max(0, dragEnterDepth - 1);
    if (dragEnterDepth === 0 || !formElement?.contains(event.relatedTarget as Node)) {
      dragEnterDepth = 0;
      isDragOver = false;
    }
  }

  function isFileDrag(event: DragEvent): boolean {
    const transfer = event.dataTransfer;
    return Boolean(transfer?.types.includes('Files') || transfer?.files.length);
  }

  // =========================================================================
  // Form Submission
  // =========================================================================

  function handleSubmit(event: SubmitEvent): void {
    if (!canSubmit) {
      event.preventDefault();
      return;
    }

    // The editor's Markdown as it is now; `value` follows it, and leads it only before it is ready.
    const latestContent = composer?.getMarkdown() ?? value;
    const trimmedContent = latestContent.trim();

    // Re-check for whitespace-only after getting latest content
    const readyAttachments = attachments.filter((a) => a.status === 'ready');
    const promotedPastes = readyAttachments.filter(
      (attachment) => attachment.restoreText !== undefined,
    );
    if (trimmedContent.length === 0 && promotedPastes.length === 0 && !hasReadyAttachments) {
      event.preventDefault();
      return;
    }

    // Each promoted paste goes into the Markdown as it was pasted, where it was pasted.
    const pastes = promotedPastes.map((attachment) => ({
      id: attachment.id,
      text: attachment.restoreText ?? '',
    }));
    const submittedContent = (
      composer === null
        ? `${latestContent}${pastes.map((paste) => paste.text).join('')}`
        : composer.markdownWith(pastes)
    ).trim();
    if (submittedContent.length === 0 && !hasReadyAttachments) {
      event.preventDefault();
      return;
    }
    const message: MessageInput = {
      role: 'user',
      content: submittedContent,
    };
    const omittedAttachmentNames = attachments
      .filter(needsAttention)
      .map((attachment) => attachment.file.name);

    // A failed file is omitted, so every attachment here is ready.
    onsubmit?.(
      message,
      readyAttachments.filter((attachment) => attachment.restoreText === undefined),
    );

    // In standalone mode, prevent default form submission
    if (!isFormActionMode) {
      event.preventDefault();

      if (clearOnSubmit) {
        // Clear state
        value = '';
        abortUploads();
        attachments.forEach((a) => URL.revokeObjectURL(a.previewUrl));
        attachments = [];
        // A host that persists drafts must observe the settled empty composer. Without this, a
        // route return can restore the text that was just accepted while the component unmounts.
        onComposerInput?.(value);
      }

      // Restore focus to editor
      focusEditor();
      omittedAttachmentStatus =
        omittedAttachmentNames.length === 0
          ? undefined
          : labels.attachmentOmittedAfterSend(omittedAttachmentNames.join(', '));
      announcer.announce(
        omittedAttachmentStatus === undefined
          ? 'Message sent'
          : `Message sent. ${omittedAttachmentStatus}`,
      );
    } else {
      // In form action mode, sync the bound value with trimmed content
      // so the hidden input sends the same content as the callback.
      // This fixes debounce lag and ensures consistent data.
      flushSync(() => {
        value = submittedContent;
        for (const attachment of promotedPastes) {
          URL.revokeObjectURL(attachment.previewUrl);
          composer?.releasePosition(attachment.id);
        }
        attachments = attachments.filter((attachment) => attachment.restoreText === undefined);
      });
    }
  }

  // =========================================================================
  // Keyboard Handling
  // =========================================================================

  /**
   * Every keydown in the editor, before its keymaps: `true` takes the key. The host's handler goes
   * first, then the formatting shortcuts, then Enter, which sends or goes on to the editor.
   */
  function handleEditorKeyDown(event: KeyboardEvent): boolean {
    // During composition (Japanese, Chinese, Korean input) Enter confirms the candidate.
    if (event.isComposing || isComposing || composer?.isComposing() === true) return false;

    // The link popover moves focus to its address field only once it is placed and painted, so an
    // Escape pressed as soon as it shows lands here; it closes the popover as it would there.
    if (event.key === 'Escape' && linkEditing !== null) {
      closeLinkPopover();
      return true;
    }

    onComposerKeyDown?.(event);
    if (event.defaultPrevented) return true;

    const format = composerShortcutFormat(event);
    if (format) {
      applyFormat(format);
      return true;
    }

    if (event.key !== 'Enter' || event.altKey) return false;
    if (event.shiftKey) {
      // Shift and Enter is always a new line: a paragraph, a list item or a line of code.
      composer?.insertNewLine();
      return true;
    }
    if (!shouldSubmitOnEnter(event)) return false;
    if (canSubmit) formElement?.requestSubmit();
    return true;
  }

  /**
   * Whether this Enter sends. Command or Control with Enter always does. A plain Enter does under
   * `enter` except in a list item or a block of code, where it goes on to the next item or line,
   * and under `enter-if-single-line` only in a one-line paragraph.
   */
  function shouldSubmitOnEnter(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey) return true;
    if (submitOn === 'modifier-enter') return false;
    const block = composer?.caretBlock() ?? 'paragraph';
    if (submitOn === 'enter') return block !== 'list' && block !== 'code';
    // The editor's own document, not `value`: the Markdown sent drops the empty paragraph a
    // Shift and Enter leaves, so `value` still reads as one line while the caret is on a second.
    return block === 'paragraph' && (composer?.isSingleLine() ?? !value.includes('\n'));
  }

  function handleCompositionStart(): void {
    isComposing = true;
  }

  function handleCompositionEnd(): void {
    isComposing = false;
  }

  // =========================================================================
  // Links
  // =========================================================================

  /** The link being written or changed in the popover, and the caret it is drawn under. */
  let linkEditing = $state.raw<(ComposerLinkState & { anchor: ComposerAnchor }) | null>(null);

  function openLinkPopover(editor: RichComposer): void {
    linkEditing = { ...editor.linkState(), anchor: editor.linkAnchor() };
  }

  function insertLink(url: string, text: string | undefined = undefined): void {
    const editing = linkEditing;
    linkEditing = null;
    composer?.applyLink(url, text, editing?.href !== undefined);
  }

  function removeLinkFromPopover(): void {
    const editing = linkEditing;
    linkEditing = null;
    composer?.removeLink(editing?.range ?? null);
  }

  function closeLinkPopover(): void {
    linkEditing = null;
    composer?.focus();
  }

  // =========================================================================
  // Imperative API
  // =========================================================================

  /** Focus the editor, now or, while its engine loads, as soon as it is ready. */
  export function focus(): void {
    focusEditor();
  }

  export function clear(): void {
    value = '';
    abortUploads();
    attachments.forEach((a) => URL.revokeObjectURL(a.previewUrl));
    attachments = [];
    omittedAttachmentStatus = undefined;
  }

  export function getAttachments(): ChatAttachment[] {
    return [...attachments];
  }

  export function getValue(): string {
    return value;
  }

  /**
   * Replace the composer's content with `markdown` and tell `onComposerInput`. Before the editor
   * is ready, it shows `markdown` once it is.
   */
  export function setValue(markdown: string): void {
    // The editor takes it from `value` (see the effect that writes `value` into it).
    if (markdown === value) return;
    flushSync(() => {
      value = markdown;
    });
    onComposerInput?.(markdown);
  }

  /** Send what the composer holds, as Send would; nothing happens while it cannot be sent. */
  export function submit(): void {
    if (canSubmit) formElement?.requestSubmit();
  }

  /**
   * Applies a formatting command to the composer's selection: toggles bold, italic, inline code
   * or a bullet list, or opens the link popover to link it.
   */
  export function applyFormat(format: ChatComposerFormat): void {
    const editor = composer;
    if (editor === null || boxDisabled || paused) return;
    if (format === 'link') openLinkPopover(editor);
    else editor.toggle(format);
  }

  export function addFiles(files: File[]): void {
    if (!allowAttachments) return;
    files.forEach((file) => addAttachment(file));
  }

  // =========================================================================
  // Cleanup
  // =========================================================================

  // The composer's own teardown rather than the form's: a blocked row replaces the form for a
  // while, and the files attached before it came must outlive it.
  $effect(() => () => {
    abortUploads();
    attachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
  });
</script>

<div class="chat-input-shell">
  {#if blocked !== undefined}
    <div
      bind:this={blockedElement}
      class={classNames('chat-input', 'chat-input-blocked', className)}
      data-chat-composer-status="blocked"
      role="group"
      aria-label={labels.composerUnavailable}
    >
      <div class="chat-input-blocked-message">
        {#if blocked.tone === 'info'}
          <Info
            class="chat-input-blocked-glyph cinder-icon-sm"
            data-tone="info"
            aria-hidden="true"
          />
        {:else}
          <TriangleAlert class="chat-input-blocked-glyph cinder-icon-sm" aria-hidden="true" />
        {/if}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions: takes focus only by script, and drops the keys typed after it -->
        <p class="chat-input-blocked-reason" tabindex="-1" onkeydown={dropTyping}>
          {blocked.reason}
        </p>
      </div>
      {#if blocked.action !== undefined || blocked.link !== undefined}
        <div class="chat-input-blocked-actions">
          {#if blocked.link !== undefined}
            {#if blocked.link.href !== undefined}
              <Button
                variant="ghost"
                size="sm"
                href={blocked.link.href}
                label={blocked.link.label}
                onclick={blocked.link.onclick}
              />
            {:else}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                label={blocked.link.label}
                onclick={blocked.link.onclick}
              />
            {/if}
          {/if}
          {#if blocked.action !== undefined}
            {#if blocked.action.href !== undefined}
              <Button
                variant={blocked.action.primary === true ? 'primary' : 'secondary'}
                size="sm"
                href={blocked.action.href}
                label={blocked.action.label}
                onclick={blocked.action.onclick}
              />
            {:else}
              <Button
                type="button"
                variant={blocked.action.primary === true ? 'primary' : 'secondary'}
                size="sm"
                label={blocked.action.label}
                onclick={blocked.action.onclick}
              />
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  {:else if notice !== undefined}
    <!-- Archived or read only: one neutral bar in place of the composer. It is not a Callout because
         it is the composer's own box (same frame, role group and tooltip label), not a notice about
         the transcript above it. The secondary action sits on the left and the primary one on the
         right, after the words. -->
    <div
      class={classNames('chat-input', 'chat-input-blocked', 'chat-input-notice', className)}
      data-chat-composer-status={notice.kind}
      data-chat-notice-wrapped={noticeWrapped ? '' : undefined}
      bind:this={noticeElement}
      role="group"
      aria-label={notice.kind === 'archived' ? labels.chatArchived : labels.chatReadOnly}
    >
      <div class="chat-input-blocked-message">
        {#if notice.kind === 'archived'}
          <svg
            class="chat-input-notice-glyph cinder-icon-sm"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect width="20" height="5" x="2" y="3" rx="1" />
            <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
            <path d="M10 12h4" />
          </svg>
          <p class="chat-input-blocked-reason" dir="auto">{statusText}</p>
        {:else}
          <svg
            class="chat-input-notice-glyph cinder-icon-sm"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          <p class="chat-input-blocked-reason" dir="auto">
            {#if notice.tooltip !== undefined}
              <button type="button" class="chat-input-notice-label" bind:this={noticeLabelRef}>
                {statusText}
              </button>
              <Tooltip
                text={notice.tooltip}
                class="chat-input-tooltip"
                placement="top"
                triggerRef={noticeLabelRef}
                closeOnPress={false}
              />
            {:else}
              {statusText}
            {/if}
          </p>
        {/if}
      </div>
      {#if noticeHasActions}
        <div class="chat-input-blocked-actions">
          {#if notice.kind === 'archived'}
            {#if notice.newChat !== undefined}
              {@render noticeAction(notice.newChat, 'secondary')}
            {/if}
            {#if notice.unarchive !== undefined}
              {@render noticeAction(notice.unarchive, 'primary')}
            {/if}
          {:else if notice.request !== undefined}
            {@render noticeAction(notice.request, 'primary')}
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    {#if connectionNotice}
      {@render connectionNotice()}
    {/if}
    {#if drawerStatus !== undefined}
      <!-- A drawer above the box: it pushes the transcript up and leaves the composer's bottom
           edge where it was. -->
      {#snippet drawerIcon()}
        {#if drawerStatus?.kind === 'reconnecting'}
          <Spinner size="sm" label={statusText ?? ''} class="chat-input-drawer-glyph" />
        {:else if drawerTone === 'warning' || drawerTone === 'danger'}
          <TriangleAlert class="chat-input-drawer-glyph cinder-icon-sm" aria-hidden="true" />
        {:else}
          <Info class="chat-input-drawer-glyph cinder-icon-sm" aria-hidden="true" />
        {/if}
      {/snippet}
      <Callout
        id={drawerId}
        class="chat-input-drawer"
        data-chat-composer-drawer={drawerStatus.kind}
        variant={drawerTone}
        semantic="note"
        icon={drawerIcon}
        aria-label={drawerStatus.kind === 'offline'
          ? labels.offline
          : drawerStatus.kind === 'draft-restored'
            ? labels.draftRestored
            : labels.notice}
      >
        {statusText}
        {#if drawerStatus.kind === 'drawer-notice' && drawerStatus.sendDisabledReason !== undefined}
          <span id={drawerReasonId} class="chat-input-drawer-reason" dir="auto">
            {drawerStatus.sendDisabledReason}
          </span>
        {/if}
        {#snippet action()}
          {#if drawerStatus.kind === 'draft-restored'}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              class="chat-input-drawer-action"
              label={COMPOSER_DISCARD_DRAFT_LABEL}
              onclick={discardRestoredDraft}
            />
          {:else if drawerStatus.kind === 'drawer-notice' && drawerStatus.action !== undefined}
            {@render noticeAction(drawerStatus.action, 'secondary')}
          {/if}
        {/snippet}
      </Callout>
    {/if}
    <form
      bind:this={formElement}
      class={classNames('chat-input', isDragOver && 'chat-input-dragover', className)}
      data-compact={compact || undefined}
      data-live-follow-ups={liveFollowUps || undefined}
      data-controls-folded={folded || undefined}
      data-ready={(canSubmit && !offline && !showStopButton) || undefined}
      data-queueing={queueing || undefined}
      data-single-row={!allowAttachments && controls === undefined && toolbar === undefined
        ? ''
        : undefined}
      method="POST"
      {action}
      onsubmit={handleSubmit}
      data-formatting-open={formattingOpen || undefined}
      onpointerdowncapture={noteStopPress}
      onkeydowncapture={noteStopPress}
      onfocusin={handleFocusIn}
      onfocusout={handleFocusOut}
      onpaste={handlePaste}
      ondropcapture={handleDrop}
      ondragenter={handleDragEnter}
      ondragover={handleDragOver}
      ondragleave={handleDragLeave}
      oncompositionstart={handleCompositionStart}
      oncompositionend={handleCompositionEnd}
      aria-label={labels.composer}
      aria-busy={sending || starting !== undefined || undefined}
      {...rest}
    >
      {#if isDragOver}
        <div class="chat-input-drop-overlay" aria-hidden="true">
          <Paperclip class="cinder-icon-md" />
          <span>{labels.dropFiles}</span>
        </div>
      {/if}
      <!-- Hidden input for form action mode -->
      {#if isFormActionMode}
        <input type="hidden" {name} {value} />
      {/if}

      {#if header}
        <div class="chat-input-header">{@render header()}</div>
      {/if}

      <!-- Only a script can show this row (it opens on the editor's focus) or work its buttons, so
           server HTML carries none of it: there it could only be words nothing reveals. -->
      {#if formattingToolbar && scripted}
        <div class="chat-input-format">
          <div class="chat-input-toolbar" role="toolbar" aria-label={labels.formatting}>
            {#each FORMATTING_BUTTONS as button (button.format)}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={button.label}
                aria-keyshortcuts={button.keyshortcuts}
                disabled={boxDisabled || paused || sendBlocked}
                onmousedown={(event: MouseEvent) => event.preventDefault()}
                onclick={() => applyFormat(button.format)}
              >
                <button.icon class="cinder-icon-sm" />
              </Button>
            {/each}
          </div>
          <p class="chat-input-format-hint" aria-hidden="true">
            {#each FORMATTING_HINTS as shortcut (shortcut)}<span>{shortcut}</span>{/each}
          </p>
        </div>
      {/if}

      <!-- Attachments: a strip of chips that wraps onto further rows when they do not fit, so no
           chip is ever cut off, and, only while a failure blocks Send, one line under it that says
           what happened. -->
      {#if attachments.length > 0}
        <div class="chat-input-attachment-strip">
          <ul
            id={attachmentListId}
            class="chat-input-attachments"
            aria-label={labels.attachedFiles}
          >
            {#each attachments as attachment (attachment.id)}
              <li
                class="chat-input-attachment-wrapper"
                data-attachment-state={attachment.status}
                data-attachment-id={attachment.id}
              >
                <ChatAttachmentPreview
                  {attachment}
                  {labels}
                  picked={pickedFailureId === undefined
                    ? undefined
                    : pickedFailureId === attachment.id}
                  onactivate={chipActivation(attachment)}
                  activateLabel={attachments.filter(needsAttention).length > 1
                    ? labels.showAttachmentFailureAccessible(attachment.file.name)
                    : labels.retryAttachmentAccessible(attachment.file.name)}
                >
                  {#snippet action()}
                    <Button
                      type="button"
                      variant="ghost-danger"
                      size="xs"
                      quiet
                      iconOnly
                      class="chat-input-attachment-remove"
                      label={labels.removeAttachment}
                      aria-label={labels.removeAttachmentAccessible(attachment.file.name)}
                      onclick={() => removeAttachment(attachment.id)}
                    >
                      <X class="cinder-icon-xs" aria-hidden="true" />
                    </Button>
                  {/snippet}
                </ChatAttachmentPreview>
              </li>
            {/each}
          </ul>
          {#if failureLine !== undefined}
            <!-- The failure is the standard danger notice, the same Callout every other chat notice
                 is: its glyph, the words with the file's name as the token the chip above has, and
                 the action at the trailing end. It is not a live region; the composer's live
                 region tells it once. -->
            <Callout
              variant="danger"
              semantic="note"
              actionLayout={failureLine.type !== 'many' &&
              (failureLine.action === 'retry' || failureLine.action === 'remove')
                ? 'beside'
                : 'fit'}
              class="chat-input-attachment-reason"
              data-chat-attachment-failure
            >
              {#snippet icon()}
                <TriangleAlert aria-hidden="true" />
              {/snippet}
              <span id={attachmentReasonId} class="chat-input-attachment-reason-text" dir="auto"
                >{#if failureLineParts}{failureLineParts.before}<span
                    class="chat-input-attachment-reason-name"
                    title={failureLineParts.name}>{failureLineParts.name}</span
                  >{failureLineParts.after}{:else}{failureLineText}{/if}</span
              >
              {#if failureLine.type === 'many' && failureLine.reasons.length > 1}
                <span>{labels.attachmentFailureDetailsHint}</span>
              {/if}
              {#snippet action()}
                {#if failureLine.type !== 'many' && (failureLine.action === 'retry' || failureLine.action === 'remove')}
                  <!-- One file, one obvious act: a glyph says it, the way the chip's own remove does.
                       Its name says which file, so it is not only "Remove" to a screen reader. -->
                  <Button
                    type="button"
                    variant={failureLine.action === 'retry' ? 'ghost' : 'ghost-danger'}
                    size="xs"
                    quiet
                    iconOnly
                    class="chat-input-attachment-reason-action"
                    label={failureLineActionLabel ?? ''}
                    aria-label={failureLine.action === 'retry'
                      ? labels.retryAttachmentAccessible(failureLine.attachment.file.name)
                      : labels.removeAttachmentAccessible(failureLine.attachment.file.name)}
                    onclick={() => runFailureLineAction()}
                  >
                    {#if failureLine.action === 'retry'}
                      <RotateCcw class="cinder-icon-xs" aria-hidden="true" />
                    {:else}
                      <X class="cinder-icon-xs" aria-hidden="true" />
                    {/if}
                  </Button>
                {:else if failureLine.type === 'many'}
                  <!-- Keep retrying a file visually distinct from removing it from the draft. -->
                  {#if failureLine.action === 'retry-some'}
                    <Button
                      type="button"
                      variant="soft-danger"
                      size="sm"
                      class="chat-input-attachment-reason-action"
                      label={labels.removeFailedAttachments}
                      aria-label={labels.removeFailedAttachmentsAccessible(
                        failureLine.count - failureLine.retryable,
                      )}
                      onclick={() => runFailureLineAction('remove')}
                    />
                    <RetryButton
                      class="chat-input-attachment-reason-action"
                      label={labels.retryAttachments(failureLine.retryable)}
                      ariaLabel={labels.retryAttachmentsAccessible(failureLine.retryable)}
                      onclick={() => runFailureLineAction('retry')}
                    />
                  {:else if failureLine.action === 'retry-all'}
                    <RetryButton
                      class="chat-input-attachment-reason-action"
                      label={labels.retryAllAttachments}
                      onclick={() => runFailureLineAction()}
                    />
                  {:else}
                    <Button
                      type="button"
                      variant="soft-danger"
                      size="sm"
                      class="chat-input-attachment-reason-action"
                      label={labels.removeAllFailedAttachments}
                      onclick={() => runFailureLineAction()}
                    />
                  {/if}
                {/if}
              {/snippet}
            </Callout>
          {/if}
        </div>
      {/if}

      <!-- Editor area -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex: disabled drafts scroll in this named region -->
      <div
        class="chat-input-editor-container"
        role={boxDisabled ? 'region' : undefined}
        aria-label={boxDisabled ? resolvedComposerLabel : undefined}
        tabindex={boxDisabled ? 0 : undefined}
        data-disabled={boxDisabled || undefined}
      >
        <!-- The placeholder is drawn under the editor while it is empty, and while its engine
             loads; the editor names it to assistive technology with `aria-placeholder`. -->
        {#if value === ''}
          <p class="chat-input-placeholder" aria-hidden="true">{resolvedPlaceholder}</p>
        {/if}
        <div
          bind:this={editorHost}
          class="chat-input-editor"
          data-disabled={boxDisabled || undefined}
          data-paused={paused || undefined}
          data-ready={composer !== null || undefined}
        ></div>
      </div>

      <!-- Footer with actions -->
      <div class="chat-input-footer">
        <div class="chat-input-footer-left" bind:this={footerLeftElement}>
          {#if allowAttachments}
            <input
              bind:this={fileInputRef}
              id={`${id}-file-picker`}
              type="file"
              accept={acceptedTypes.join(',')}
              multiple
              class="cinder-sr-only"
              onchange={handleFileSelect}
              aria-label={labels.attachFiles}
              aria-hidden="true"
              tabindex={-1}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              quiet
              iconOnly
              class="chat-input-attach"
              label={labels.attachFile}
              onclick={() => fileInputRef?.click()}
              disabled={disabled || paused || sendBlocked}
              aria-label={labels.attachFile}
            >
              <Paperclip class="cinder-icon-sm" />
            </Button>
          {/if}

          {#if toolbar}
            {@render toolbar(toolbarContext)}
          {/if}
          {#if controls}
            {@render controls(controlsContext)}
          {/if}

          <!-- Visually hidden shortcut description: always in the accessibility tree even when hint is container-queried away -->
          <span id={shortcutDescriptionId} class="cinder-sr-only">
            {#if showStopButton && !allowFollowUp}
              Response is streaming. Use the stop button to stop generation.
            {:else if showStopButton || showSideStopButton}
              Response is streaming. {followUpInstruction} Use the stop button to stop generation.
            {:else if submitOn === 'modifier-enter'}
              Press Command+Enter or Control+Enter to send. Press Enter for a newline.
            {:else if submitOn === 'enter-if-single-line' && value.includes('\n')}
              This message has multiple lines. Use the send button to send it. Press Enter for a
              newline.
            {:else if submitOn === 'enter-if-single-line'}
              Press Enter to send a single-line message. Press Shift+Enter for a newline.
            {:else}
              Press Enter to send. Press Shift+Enter for a newline.
            {/if}
          </span>
        </div>

        <div class="chat-input-footer-right">
          {#if actions}
            {@render actions()}
          {/if}

          {#if runElapsed !== undefined}
            <!-- The run toolbar: the word and the clock are their own elements, never joined by a
                 separator glyph. It stays on screen while Stop shows (row C4): the clock is how
                 long the run has worked, which the icon-only Stop does not say. It stands in the
                 footer's right group, just before Stop: the left group is not drawn at all in a
                 single-row composer, which is every composer that has only Send in its toolbar. -->
            <span class="chat-input-running" data-chat-running="" aria-live="polite">
              <span class="chat-input-running-label">{COMPOSER_RUNNING_LABEL}</span>
              <span class="chat-input-running-time">{runElapsed}</span>
            </span>
          {/if}

          {#if showSideStopButton}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              class="chat-input-send"
              iconOnly
              data-chat-side-stop=""
              data-stop=""
              {@attach holdButton((element) => (stopButtonRef = element))}
              label={labels.stop}
              aria-label={labels.stopGenerating}
              aria-describedby={shortcutDescriptionId}
              onclick={() => void pressStop()}
            >
              {#snippet leadingIcon()}<Square class="cinder-icon-sm" />{/snippet}
            </Button>
            <Tooltip
              text={labels.stopGenerating}
              class="chat-input-tooltip"
              placement="top"
              triggerRef={stopButtonRef}
            />
          {/if}

          {#if shownPausedReason !== undefined}
            <span id={pausedReasonId} class="chat-input-paused-reason">{shownPausedReason}</span>
          {/if}
          {#if queued && queueNote !== undefined}
            <span id={queueNoteId} class="cinder-sr-only">{queueNote}</span>
          {/if}

          <!-- One Send/Stop/Answer button stays mounted, so focus is never dropped as the run starts and ends. -->
          <Button
            type={showStopButton ? 'button' : 'submit'}
            variant={sendVariant}
            size="sm"
            class="chat-input-send"
            data-chat-send=""
            {@attach holdButton((element) => (sendButtonRef = element))}
            data-stop={showStopButton ? '' : undefined}
            disabled={showStopButton ? false : !canSubmit}
            {...sendButtonIconOnly ? { iconOnly: true as const } : { iconOnly: false as const }}
            label={showStopButton ? labels.stop : sendLabel}
            aria-label={sendAccessibleName}
            aria-describedby={[shortcutDescriptionId, ...sendReasonIds].join(' ')}
            onclick={handleSendButtonClick}
          >
            {#snippet leadingIcon()}
              {#if showStopButton}
                <Square class="cinder-icon-sm" />
              {:else if showSendingSpinner}
                <Spinner size="sm" label="" class="chat-input-spinner" />
              {:else if queued}
                <ListOrdered class="cinder-icon-sm" data-chat-queue-icon="" />
              {:else}
                <SendHorizontal class="cinder-icon-sm" />
              {/if}
            {/snippet}
          </Button>
          <Tooltip
            text={sendTooltipText}
            class="chat-input-tooltip"
            placement="top"
            triggerRef={sendButtonRef}
          />
        </div>
      </div>

      <!-- Error display -->
      {#if error}
        <p id={errorId} class="chat-input-error" role="alert">
          {error}
        </p>
      {/if}
    </form>
  {/if}
  <!-- Outside the form, so Enter in its fields never sends the message. -->
  {#if linkEditing !== null && richComposerModule !== null}
    <richComposerModule.LinkPopover
      id={`${id}-link`}
      mode={linkEditing.href === undefined ? 'insert' : 'edit'}
      initialUrl={linkEditing.href ?? ''}
      initialText={linkEditing.text}
      hasSelection={linkEditing.hasSelection}
      anchorElement={linkEditing.anchor}
      oninsert={insertLink}
      onremove={removeLinkFromPopover}
      onclose={closeLinkPopover}
      onOutsideDismiss={() => (linkEditing = null)}
    />
  {/if}
  {#if blocked === undefined && notice === undefined}
    {#if omittedAttachmentStatus !== undefined}
      <p class="chat-input-status" data-chat-attachment-omitted>{omittedAttachmentStatus}</p>
    {:else if statusText && drawerStatus === undefined}
      <p class="chat-input-status" data-chat-composer-status={status?.kind}>{statusText}</p>
    {:else if hintText !== undefined && status?.kind !== 'reconnecting'}
      <p class="chat-input-hint" aria-hidden="true" data-chat-keyboard-hint={keyboardHint}>
        {hintText}
      </p>
    {/if}
  {/if}
  <!-- Screen reader announcements -->
  <div aria-live="polite" aria-atomic="true" class="cinder-sr-only">
    {announcer.message}
  </div>
</div>

{#snippet noticeAction(action: ChatComposerBlockedAction, variant: 'primary' | 'secondary')}
  {#if action.href !== undefined}
    <Button {variant} size="sm" href={action.href} label={action.label} onclick={action.onclick} />
  {:else}
    <Button type="button" {variant} size="sm" label={action.label} onclick={action.onclick} />
  {/if}
{/snippet}

<style>
  /* Compact: the field and Send (or Stop) are one row, with no controls beside them. */
  .chat-input[data-compact] {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--cinder-space-0-5, 0.125rem);
    padding: var(--cinder-space-2) var(--cinder-space-2) var(--cinder-space-2) 0;
  }

  .chat-input[data-compact] .chat-input-footer,
  .chat-input[data-compact] .chat-input-footer-right {
    display: contents;
  }

  /* Send and Stop are icon-only, so their glyph is never hidden: without it the button is an empty
   * circle with no visible meaning. */
  .chat-input[data-compact] .chat-input-footer-left,
  .chat-input[data-compact] .chat-input-running {
    display: none;
  }

  /* One layout in every state: with nothing in the toolbar but Send, the editor and Send share one
   * row. A second row appears only when the toolbar holds more than Send; a wrapped line grows
   * the editor inside the same row. */
  .chat-input[data-single-row]:not([data-compact]) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    padding-inline-end: var(--cinder-space-2);
  }

  .chat-input[data-single-row]:not([data-compact]) .chat-input-editor-container {
    grid-column: 1;
    grid-row: 1;
  }

  .chat-input[data-single-row]:not([data-compact]) .chat-input-footer {
    display: contents;
  }

  .chat-input[data-single-row]:not([data-compact]) .chat-input-footer-left {
    display: none;
  }

  .chat-input[data-single-row]:not([data-compact]) .chat-input-footer-right {
    grid-column: 2;
    grid-row: 1;
  }

  /* Keep the elevated composer legible on a matching background. Its field edge stays
   * neutral until a draft is ready. Focus draws a ring around the entire composer. */
  .chat-input {
    --_chat-input-radius: calc(var(--cinder-radius-lg) * 2);
    position: relative;
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-0-5, 0.125rem);
    background: var(--cinder-control-background);
    border: var(--cinder-border-width) solid var(--cinder-control-border);
    border-radius: var(--_chat-input-radius);
    box-shadow: var(--cinder-shadow-md);
    padding: var(--cinder-space-0-5, 0.125rem) 0;
    padding-block-end: var(--cinder-space-0-5, 0.125rem);
    transition: box-shadow var(--cinder-duration-fast) var(--cinder-ease-standard);
  }

  /* `:focus-within`, so the ring shows whichever control in the box holds focus, the editor
   * included, and never depends on the host's markup. */
  .chat-input:focus-within {
    box-shadow:
      var(--cinder-shadow-md),
      0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }

  /* The message of a blocked box takes focus only by script, and the ring above is its own. */
  .chat-input-blocked-reason:focus {
    outline: none;
  }

  /* A ready draft (C2): an accent border, with Send filled with the accent. Unfocused it draws no
   * ring, so a ring on a composer always means it holds focus and two ringed composers on a page
   * never read as two focused ones (round three). Focused, a wider tint surrounds the focus ring
   * below. Offline and a running Stop never mark the box ready. */
  .chat-input[data-ready] {
    --_chat-input-ready-ring: calc(var(--cinder-ring-width) * 1.5);
    --_chat-input-ready-tint: color-mix(in oklch, var(--cinder-accent-solid), transparent 70%);
    border-color: var(--cinder-accent-solid);
  }

  /* Focused, the solid focus ring stays innermost and the ready ring surrounds it, so the two are
   * told apart: a ring of the focus colour, then the accent tint beyond it. */
  .chat-input[data-ready]:focus-within {
    box-shadow:
      var(--cinder-shadow-md),
      0 0 0 var(--cinder-ring-width) var(--cinder-ring-color),
      0 0 0 calc(var(--cinder-ring-width) + var(--_chat-input-ready-ring))
        var(--_chat-input-ready-tint);
  }

  @media (forced-colors: active) {
    .chat-input {
      border-color: CanvasText;
    }

    .chat-input:focus-within {
      outline: var(--cinder-ring-width) solid Highlight;
      outline-offset: 1px;
    }
  }

  /* The box holds the focus itself after a Stop by touch. Nothing in it takes typing then, so no
   * ring says it would. */
  .chat-input:focus,
  .chat-input[data-ready]:focus {
    outline: none;
    box-shadow: var(--cinder-shadow-md);
  }

  /* A notice above the box (offline, a restored draft, a blocking reason) is Cinder's Callout, one
   * layout for every tone. It starts on the composer's left edge and takes its height from the
   * transcript above, so the composer's bottom edge stays where it was. */
  :global(.chat-input-drawer) {
    padding-inline: var(--cinder-space-3);
    font-size: var(--cinder-text-sm);
  }

  :global(.chat-input-drawer .chat-input-drawer-glyph) {
    flex: none;
  }

  /* The run toolbar: Running and the clock, each its own element, in muted text. */
  .chat-input-running {
    display: inline-flex;
    flex: none;
    align-items: baseline;
    gap: var(--cinder-space-1-5);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
    white-space: nowrap;
  }

  .chat-input-running-time {
    font-variant-numeric: tabular-nums;
  }

  @media (max-width: 639.98px) {
    .chat-input[data-live-follow-ups] .chat-input-running {
      display: none;
    }
  }

  /* In the narrowest column the word gives way to the clock: "Running 0:12" beside Stop left the
   * placeholder a column that broke "follow-up…" onto a second line. The word is only hidden
   * from the eye (it stays in the live region's text), and the clock stays. */
  @container (max-inline-size: 21.99rem) {
    .chat-input:not([data-live-follow-ups]) .chat-input-running-label {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      margin: -1px;
      padding: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  .chat-input-dragover {
    border-style: dashed;
    border-color: var(--cinder-accent-solid);
    background: color-mix(in oklch, var(--cinder-accent-solid), transparent 95%);
  }

  .chat-input-drop-overlay {
    position: absolute;
    z-index: 1;
    inset: var(--cinder-space-2);
    display: grid;
    place-content: center;
    justify-items: center;
    gap: var(--cinder-space-2);
    border: 2px dashed var(--cinder-accent-solid);
    border-radius: calc(var(--_chat-input-radius) - var(--cinder-space-1));
    background: color-mix(in oklch, var(--cinder-surface-raised), transparent 8%);
    color: var(--cinder-text-default);
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    font-weight: var(--cinder-font-medium);
    pointer-events: none;
  }

  /* Attachments: a strip of chips above the text field. The chips wrap onto further rows when they
   * do not fit, so none is ever cut off and a failed file's name, remove and retry controls are
   * always on screen (round three: a scrolling row with an edge fade hid the failed chip at 375
   * through three rounds). A failure that blocks Send says what happened in one line under it. */
  .chat-input-attachment-strip {
    display: flex;
    flex-direction: column;
    /* The notice sits as far under the chips as the editor does: the composer's own gap. */
    gap: var(--cinder-space-0-5, 0.125rem);
    min-inline-size: 0;
    padding-inline: var(--cinder-space-3);
  }

  .chat-input-attachments {
    display: flex;
    flex-flow: row wrap;
    align-items: center;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  @media (any-pointer: coarse) {
    /* The line's action reaches 44px by a hit area that overhangs it, over the chips above, so the
     * line paints above them and the action keeps every tap on it. The line's words answer no tap,
     * so the hit areas of the chips above reach under them. */
    :global(.chat-input-attachment-reason) {
      position: relative;
      z-index: 1;
      pointer-events: none;
    }

    :global(.chat-input-attachment-reason .chat-input-attachment-reason-action) {
      pointer-events: auto;
    }

    /* A chip's remove control reaches 44px by a hit area that overhangs its row, over the editor
     * under the strip: the chip paints above the editor, so the whole area answers the tap. */
    .chat-input-attachment-wrapper {
      position: relative;
      z-index: 1;
    }
  }

  .chat-input-attachment-wrapper {
    display: flex;
    flex: none;
    min-inline-size: 0;
    /* Let a narrow strip use the whole row when 70% would leave no room for
     * the file name between the glyph and the remove button. */
    max-inline-size: min(100%, clamp(8rem, 70%, 14rem));
  }

  /* The failure is Cinder's danger Callout: its box, glyph, tone and action slot are the notice's
   * own. Only the file's name is Chat's: a thing, not prose, so it takes the chip's own face (body
   * colour, medium weight, a quiet fill), stays whole on one line, and shortens to an ellipsis
   * only when it is wider than the notice itself. */
  .chat-input-attachment-reason-name {
    display: inline-block;
    max-inline-size: 100%;
    overflow: hidden;
    box-sizing: border-box;
    padding-inline: var(--cinder-space-1);
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-medium);
    text-overflow: ellipsis;
    white-space: nowrap;
    /* An inline block that clips takes its bottom edge as its baseline; this puts its text back on
     * the sentence's line. */
    vertical-align: bottom;
  }

  /* Editor container. */
  .chat-input-editor-container {
    --_chat-input-row-height: var(--_cinder-painted-height-sm, 1.75rem);
    min-block-size: var(--_chat-input-row-height);
  }

  /* The chips stand as far under the composer's top edge as they stand in from its side, at every
   * pointer type. */
  .chat-input-attachment-strip {
    padding-block-start: calc(var(--cinder-space-3) - var(--cinder-space-0-5));
  }

  /* Under the agent header row, or the formatting row while it is open (it is in the page and
   * hidden otherwise), the strip needs no inset of its own: the row above already stands it off the
   * composer's edge. */
  .chat-input-header ~ .chat-input-attachment-strip,
  .chat-input[data-formatting-open] .chat-input-format ~ .chat-input-attachment-strip {
    padding-block-start: 0;
  }

  /* On a coarse pointer the editor row itself is a touch target tall. Block padding keeps one line
   * on the centre line Send and Stop share, because the editor and the placeholder both derive
   * their padding from this height. */
  @media (any-pointer: coarse) {
    .chat-input-editor-container {
      --_chat-input-row-height: var(--cinder-touch-target-min, 44px);
    }

    /* iOS zooms the page when a focused field's text is under 16px, so on a touch screen the
     * editor and its placeholder never go below that, whatever the chat's base size. */
    .chat-input-editor-container .chat-input-editor :global(.ProseMirror),
    .chat-input-editor-container .chat-input-placeholder {
      font-size: max(1rem, var(--cinder-text-base));
    }
  }

  /* A phone-width composer never types below 16px either, touch or not: a narrow window is where
   * iOS zooms the page on focus, and a pointer media query cannot tell. */
  @container (max-width: 30rem) {
    .chat-input-editor-container .chat-input-editor :global(.ProseMirror),
    .chat-input-editor-container .chat-input-placeholder {
      font-size: max(1rem, var(--cinder-text-base));
    }
  }

  .chat-input-editor-container {
    position: relative;
  }

  /* The editor's host holds the row before its engine loads, so the composer does not jump. */
  .chat-input-editor {
    min-block-size: var(--_chat-input-row-height);
  }

  /* The first line shares a centre with Send or Stop: the editable element is as tall as that
   * button and its block padding centres one line in it. All of it is the hit area. The editor
   * draws no border, well or background of its own: the composer is its box. */
  .chat-input-editor :global(.ProseMirror),
  .chat-input-placeholder {
    padding-block: calc((var(--_chat-input-row-height) - 1lh) / 2);
    padding-inline: var(--cinder-space-3);
    font: inherit;
    font-size: var(--cinder-text-base);
    line-height: var(--cinder-leading-normal);
  }

  .chat-input-editor :global(.ProseMirror) {
    display: block;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    min-block-size: var(--_chat-input-row-height);
    max-block-size: min(12rem, 35dvh);
    overflow-y: auto;
    scrollbar-gutter: stable;
    color: var(--cinder-text-default);
    background: transparent;
    outline: none;
  }

  /* Keep the disabled editor out of the tab order and let its labelled container own scrolling. */
  .chat-input-editor[data-disabled] :global(.ProseMirror) {
    max-block-size: none;
    overflow-y: visible;
  }

  .chat-input-editor-container[data-disabled] {
    max-block-size: min(12rem, 35dvh);
    overflow-y: auto;
  }

  .chat-input-placeholder {
    position: absolute;
    inset: 0 0 auto;
    margin: 0;
    overflow: hidden;
    color: var(--cinder-text-subtle);
    white-space: nowrap;
    text-overflow: ellipsis;
    pointer-events: none;
  }

  .chat-input-editor[data-disabled] :global(.ProseMirror),
  .chat-input-editor[data-paused] :global(.ProseMirror) {
    color: var(--cinder-text-muted);
    cursor: not-allowed;
  }

  /* Formatted content, as the transcript draws it, in the composer's one font size. */
  .chat-input-editor :global(.ProseMirror > * + *) {
    margin-block-start: var(--cinder-space-2);
  }

  /* A list item sits a line from the next, as a paragraph does: none of the foundation's running
   * text margin under each item. */
  .chat-input-editor
    :global(.ProseMirror :is(p, pre, blockquote, ul, ol, li, h1, h2, h3, h4, h5, h6)) {
    margin-block: 0;
    font-size: inherit;
  }

  .chat-input-editor :global(.ProseMirror :is(h1, h2, h3, h4, h5, h6)) {
    font-weight: var(--cinder-font-semibold);
  }

  .chat-input-editor :global(.ProseMirror :is(ul, ol)) {
    padding-inline-start: var(--cinder-space-5);
  }

  .chat-input-editor :global(.ProseMirror li > p) {
    margin: 0;
  }

  .chat-input-editor :global(.ProseMirror blockquote) {
    padding-inline-start: var(--cinder-space-3);
    border-inline-start: 2px solid var(--cinder-border-muted);
    color: var(--cinder-text-muted);
  }

  .chat-input-editor :global(.ProseMirror code) {
    padding-inline: var(--cinder-space-0-5);
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    font-family: var(--cinder-font-mono);
    font-size: 0.9em;
  }

  .chat-input-editor :global(.ProseMirror pre) {
    padding: var(--cinder-space-2) var(--cinder-space-3);
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-inset);
    font-family: var(--cinder-font-mono);
    font-size: 0.9em;
  }

  .chat-input-editor :global(.ProseMirror pre code) {
    padding: 0;
    background: none;
    font-size: inherit;
  }

  .chat-input-editor :global(.ProseMirror a) {
    color: var(--cinder-accent-text);
    text-decoration: underline;
  }

  /* The top row inside the border: the host's control for who the message goes to. */
  .chat-input-header {
    display: flex;
    align-items: center;
    min-inline-size: 0;
    margin-inline-start: 0;
  }

  /* The formatting row: the toolbar at the left, the words of its shortcuts at the right. It is
   * there only while the composer has been focused at its box, so an idle composer stays quiet. */
  .chat-input-format {
    display: none;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-3);
    padding-inline: var(--cinder-space-2) var(--cinder-space-3);
    padding-block-end: var(--cinder-space-1);
    border-block-end: 1px solid var(--cinder-border-muted);
  }

  .chat-input[data-formatting-open] .chat-input-format {
    display: flex;
  }

  .chat-input-toolbar {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-inline-start: calc(var(--cinder-space-2) * -1);
  }

  .chat-input-format-hint {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0 var(--cinder-space-3);
    min-inline-size: 0;
    margin: 0;
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  /* Too narrow for the shortcuts' words: the buttons carry them in their names. */
  @container (max-inline-size: 30rem) {
    .chat-input-format-hint {
      display: none;
    }
  }

  .chat-input-shell {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    min-inline-size: 0;
    inline-size: 100%;
    /* A composer on its own is held to the transcript's measure and centred, so it is the same width
     * wherever it is placed. Inside Chat the area that holds it sets its own width. */
    max-inline-size: var(--cinder-chat-message-max-width, 48rem);
    margin-inline: auto;
  }

  /* The line under the box: a status reads from the box's left edge, the hint is centred. */
  /* The reason may wrap on a narrow composer, so it never pushes Send past the composer's edge. */
  .chat-input-paused-reason {
    min-width: 0;
    font-size: var(--cinder-text-xs);
    line-height: 1.3;
    text-align: end;
    color: var(--cinder-text-muted);
  }

  .chat-input-status,
  .chat-input-hint {
    margin: 0;
    padding-inline: var(--cinder-space-1);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  .chat-input-hint {
    text-align: center;
  }

  /* The default keyboard reminder is available through the send button's accessible description;
   * keep the composer footer focused on the draft and controls. Host-provided hints remain visible. */
  .chat-input-hint[data-chat-keyboard-hint] {
    display: none;
  }

  /* A touch-only device has no keys to press: the default keyboard hint and the shortcuts' words are
   * not drawn there. A host's own hint is its own words and stays. */
  @media (hover: none) and (pointer: coarse) {
    .chat-input-format-hint {
      display: none;
    }
  }

  /* The blocked row: one compact row the height of the control row, in place of the composer. */
  .chat-input-blocked {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2) var(--cinder-space-3);
    padding-block: var(--cinder-space-2);
    padding-inline: var(--cinder-space-3);
  }

  /* The glyph and the reason are one unit: the reason wraps beside the glyph, never under it, and
   * only the actions leave for a line of their own. */
  .chat-input-blocked-message {
    display: flex;
    flex: 1 1 6rem;
    align-items: flex-start;
    gap: var(--cinder-space-2);
    min-inline-size: 0;
    /* The words' size is set on the row, so the glyph measures one line of the same text. */
    font-size: var(--cinder-text-sm);
  }

  /* Two actions leave the reason a few words a line in a narrow pane, so they wrap first. */
  .chat-input-blocked:has(.chat-input-blocked-actions > :global(:nth-child(2)))
    > .chat-input-blocked-message {
    flex-basis: 14rem;
  }

  /* The glyph is centred on the first line of the words beside it: its offset is half of what one
   * line (of the words' own size, set on the row) has over the 16px glyph, never a tuned number. */
  .chat-input-blocked :global(.chat-input-blocked-glyph) {
    flex: none;
    margin-block-start: calc((1lh - 1rem) / 2);
    color: var(--cinder-status-warning-text);
  }

  .chat-input-blocked :global(.chat-input-blocked-glyph[data-tone='info']) {
    color: var(--cinder-status-info-text);
  }

  .chat-input-blocked-reason {
    flex: 1 1 auto;
    min-inline-size: 0;
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  /* The neutral bar of an archived or read-only chat: the blocked row's layout with no warning
   * colour, the words in the body colour and the secondary action before the primary one. */
  .chat-input-notice :global(.chat-input-notice-glyph) {
    flex: none;
    margin-block-start: calc((1lh - 1rem) / 2);
    color: var(--cinder-text-muted);
  }

  .chat-input-notice .chat-input-blocked-reason {
    color: var(--cinder-text-default);
  }

  /* Archived/read-only status is a single neutral bar: keep the lock and its words together at
   * the logical start, and keep the request action at the logical end. The compact faces still
   * retain their coarse-pointer hit height without forcing a second full-width action row. */
  .chat-input-notice {
    flex-wrap: wrap;
  }

  /* The words break between words only, and the glyph with its words is never narrower than its
   * longest word, so the words are never squeezed under the actions: when the two do not fit on one
   * row the actions drop to a row of their own at the trailing edge. */
  .chat-input-notice .chat-input-blocked-message {
    flex: 1 1 0;
    min-inline-size: min-content;
  }

  .chat-input-notice .chat-input-blocked-reason {
    overflow-wrap: normal;
    word-break: normal;
    min-inline-size: min-content;
  }

  /* "Archived Nov 3" is short and reads on one line: the words ask for their whole width, so the
   * actions leave for their own row as soon as the two do not fit together, and the date (held
   * together with non-breaking spaces) is never cut. */
  .chat-input-notice[data-chat-composer-status='archived'] .chat-input-blocked-message {
    flex-basis: auto;
  }

  .chat-input-notice .chat-input-blocked-actions {
    flex: none;
  }

  /* With the actions on a row of their own the words are the first thing under the border, and the
   * line's half-leading above its capitals comes out of the top inset, as a Callout does, so the
   * capitals stand as far under the border as the buttons stand over it. The words' own size is
   * set on the message, so `1lh` and `1cap` are theirs. */
  .chat-input-notice[data-chat-notice-wrapped] .chat-input-blocked-message {
    margin-block-start: calc((1lh - 1cap) / -2);
  }

  .chat-input-notice-label {
    display: inline-flex;
    align-items: center;
    min-block-size: 1.5rem;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline dotted;
    text-underline-offset: 0.2em;
    cursor: help;
  }

  /* The label paints 24px tall; on a coarse pointer a pseudo-element that takes no layout lifts its
   * hit area to 44px, so a tap that shows who granted access lands on it and not on the bar. */
  @media (any-pointer: coarse) {
    .chat-input-notice-label {
      position: relative;
    }

    .chat-input-notice-label::before {
      content: '';
      position: absolute;
      inset-block: min(0px, calc((100% - var(--cinder-touch-target-min, 44px)) / 2));
      inset-inline: 0;
    }
  }

  .chat-input-blocked-actions {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--cinder-space-2);
    margin-inline-start: auto;
  }

  /* On a phone the actions drop to a line of their own that ends at the trailing edge, as compact
   * touch targets (rows 05a, 06m, 24x), never equal or full width, instead of overlapping the
   * reason. A tablet's conversation pane is as narrow as a phone's screen, so it is the screen
   * that decides, not the pane: there the reason wraps and the action stays at the trailing end
   * (row 06n). */
  @media (max-width: 639.98px) {
    .chat-input-blocked-actions {
      flex: 1 0 100%;
      column-gap: var(--cinder-space-1);
    }

    .chat-input-blocked-actions :global(.cinder-button) {
      flex: 0 0 auto;
    }

    .chat-input-notice .chat-input-blocked-actions {
      flex: none;
    }
  }

  /* Footer */
  .chat-input-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
    padding-inline: var(--cinder-space-2);
    /* The two-row composer's action row stands as far from the bottom border as from the sides:
     * the composer's own 2px block padding plus this makes the inline inset. */
    padding-block-end: calc(var(--cinder-space-2) - var(--cinder-space-0-5, 0.125rem));
  }

  .chat-input-footer-left,
  .chat-input-footer-right {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
  }

  /* Attach is a 28px rounded square, like the message actions, sitting inside the footer's inset
   * (at least 4px from the composer's edge), with the same quiet ring as they have. */
  .chat-input-footer-left :global(.chat-input-attach) {
    inline-size: 1.75rem;
    block-size: 1.75rem;
    min-inline-size: 0;
    min-block-size: 0;
    padding: 0;
    border-radius: var(--cinder-radius-sm);
  }

  /* The footer's left group may give width to the controls after Attach, but on a fine pointer its
   * compact face remains the 28px square Cinder gave it. Letting this item shrink made the desktop
   * target narrower than Cinder's 24px minimum. A coarse pointer keeps Cinder's existing 44px
   * pseudo-target without reserving more narrow-footer width. */
  @media (any-pointer: fine) {
    .chat-input-footer-left :global(.chat-input-attach) {
      flex: 0 0 1.75rem;
    }
  }

  .chat-input-footer-left :global(.chat-input-attach:focus-visible) {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  /* The row never wraps. Settings selects keep their natural width until the composer folds
   * them into one control, so the ghost fields cannot silently shorten their values. */
  .chat-input-footer-left {
    flex: 1 1 auto;
    flex-wrap: nowrap;
    min-inline-size: 0;
  }

  /* A composer too narrow for the host's controls tells them to fold (`data-controls-folded`). A
   * host that draws them all anyway wraps onto further lines in the composer's own width instead
   * of running under Send and widening the page. */
  .chat-input[data-controls-folded] .chat-input-footer-left {
    flex-wrap: wrap;
  }

  .chat-input-footer-left > :global(.cinder-select-field.select-variant-ghost) {
    flex: none;
  }

  .chat-input[data-live-follow-ups]
    .chat-input-footer-left
    > :global(.cinder-select-field.select-variant-ghost) {
    flex: 0 1 auto;
  }

  .chat-input-footer-right {
    flex: none;
  }

  /* Send, Queue, Answer and Stop are compact Cinder buttons. Their labels remain available to
   * assistive technology and the tooltip names the icon-only face. On coarse pointers the tooltip
   * remains available from keyboard focus; suppressing its panel would leave the focused Stop
   * control without the visual name the touch review requires. */
  /* Stop is neutral and outlined, with a filled square icon. */
  .chat-input-footer-right :global(.chat-input-send[data-stop] svg) {
    fill: currentColor;
  }

  .chat-input-footer-right :global(.chat-input-send[data-stop]) {
    border-color: var(--cinder-control-border);
  }

  /* An empty composer's Send is outlined and muted, with no grey fill. */
  .chat-input-footer-right :global(.chat-input-send:disabled) {
    border-color: var(--cinder-control-border);
    background: transparent;
    color: var(--cinder-text-muted);
  }

  /* The footer's controls are painted compact: Cinder's Button reaches 44px by a hit area that
   * takes no layout, and its focus ring wraps the painted face (Attach, Send, Stop alike). */
  @media (any-pointer: coarse) {
    /* Send and Stop sit side by side once a follow-up is typed, so their hit areas must not touch. */
    .chat-input-footer-right {
      gap: var(--cinder-space-3);
    }
  }

  .chat-input-error {
    margin: 0;
    padding-inline: var(--cinder-space-3);
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    color: var(--cinder-status-danger-text);
  }

  /* A narrow composer (its own width, never the viewport) spends a spacing step less on its sides,
   * so the field and the controls row gain width: the field's text, and the placeholder that must
   * sit exactly on it, step from --cinder-space-3 to --cinder-space-2, and the controls row from
   * --cinder-space-2 to --cinder-space-1-5. The controls keep their 44px targets. Last in the
   * sheet, so it follows the rules it narrows (COR-2327). */
  @container (max-inline-size: 30rem) {
    .chat-input-editor :global(.ProseMirror),
    .chat-input-placeholder {
      padding-inline: var(--cinder-space-2);
    }

    .chat-input-footer {
      padding-inline: var(--cinder-space-1-5);
    }
  }
</style>
