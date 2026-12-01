<script lang="ts" module>
  export type { ChatAnnounceLevel, ChatProps } from './chat.types.ts';

  const warnedSchemaVersions = new Set<number>();
</script>

<script lang="ts">
  import { setCodeHighlighterContext } from '@lostgradient/cinder';
  import { untrack } from 'svelte';
  import { defaultCodeHighlighter } from '#default-code-highlighter';
  import { classNames } from '../../utilities/class-names.ts';
  import ChatImplementation from './container/chat.svelte';
  import type { ChatAnnounceLevel, ChatProps } from './chat.types.ts';
  import { CURRENT_SCHEMA_VERSION } from './schema-version.ts';

  let {
    class: className,
    codeHighlighter,
    conversation,
    atBottom = $bindable(true),
    unreadCount = $bindable(0),
    newMessageIndicatorVisible = $bindable(false),
    hostQuestionDocked = $bindable(false),
    ...rest
  }: ChatProps = $props();

  const mergedClassName = $derived(classNames(className));

  // Chat highlights code in whatever language a transcript carries: Markdown fences, tool payloads
  // and approval commands. The consumer chooses the highlighter when Chat mounts (`codeHighlighter`);
  // without one, Chat uses the highlighter shared by every Chat, over every grammar Shiki ships.
  // With neither, `CodeBlock` draws plain code.
  const chatCodeHighlighter = untrack(() => codeHighlighter) ?? defaultCodeHighlighter;
  if (chatCodeHighlighter !== undefined) setCodeHighlighterContext(chatCodeHighlighter);

  function warnForSchemaVersion(schemaVersion: number): void {
    if (schemaVersion <= CURRENT_SCHEMA_VERSION || warnedSchemaVersions.has(schemaVersion)) return;

    warnedSchemaVersions.add(schemaVersion);
    console.warn(
      `[Chat] Conversation schema version ${schemaVersion} is newer than the supported version ${CURRENT_SCHEMA_VERSION}. Upgrade @lostgradient/chat before relying on this history.`,
    );
  }

  function warnForInitialSchemaVersion(): void {
    warnForSchemaVersion(conversation.schemaVersion);
  }

  // Run during both SSR and client initialization so a server-rendered Chat
  // still surfaces an incompatible history when it is never hydrated.
  warnForInitialSchemaVersion();

  $effect(() => {
    warnForSchemaVersion(conversation.schemaVersion);
  });

  function handleAtBottomBindingChange(value: boolean): void {
    atBottom = value;
  }

  function handleUnreadCountBindingChange(value: number): void {
    unreadCount = value;
  }

  function handleNewMessageIndicatorVisibleBindingChange(value: boolean): void {
    newMessageIndicatorVisible = value;
  }

  function handleHostQuestionDockedBindingChange(value: boolean): void {
    hostQuestionDocked = value;
  }

  // The inner implementation owns the imperative streaming + scroll API. The
  // public wrapper forwards it so consumers using `@lostgradient/chat` can drive
  // streaming through a `bind:this` to <Chat> (the inner component is not
  // exported).
  // Plain `let` (not `$state`): the instance ref is only read inside the
  // imperative forwarders, never in the template or a derivation, so it needs
  // no reactivity.
  let impl: ReturnType<typeof ChatImplementation> | undefined;

  /**
   * Begin streaming content into an existing assistant message. No-op until the
   * component is mounted (a call via a stale ref after teardown is safe).
   */
  export function beginStreaming(messageId: string): void {
    impl?.beginStreaming(messageId);
  }

  /** Append a token to the active streaming buffer. No-op until mounted. */
  export function pushToken(token: string): void {
    impl?.pushToken(token);
  }

  /** End the active streaming session. No-op until mounted. */
  export function endStreaming(): void {
    impl?.endStreaming();
  }

  /**
   * Announce consumer-rendered status text through Chat's existing live regions.
   * No-op until mounted. Built-in tool-approval announcements take precedence
   * over consumer assertive announcements to avoid duplicate urgent output.
   */
  export function announce(message: string, level: ChatAnnounceLevel = 'polite'): void {
    impl?.announce(message, level);
  }

  /**
   * Programmatically retry a failed message — the same guarded dispatch as the
   * UI Retry button (#1235). A call for a message id whose retry is still in
   * flight is ignored, so the adapter's `retryMessage` command (or the
   * `onRetry` callback) never double-fires for the same id regardless of entry
   * point. No-op until mounted.
   */
  export function retryMessage(messageId: string): void {
    impl?.retryMessage(messageId);
  }

  /** Scroll the message viewport to the bottom. No-op until mounted. */
  export function scrollToBottom(): void {
    impl?.scrollToBottom();
  }

  /** Scroll the message viewport to the top. No-op until mounted. */
  export function scrollToTop(): void {
    impl?.scrollToTop();
  }

  /** Scroll a message into the center of the transcript, resolving virtualized rows. */
  export function scrollToMessage(messageId: string): void {
    impl?.scrollToMessage(messageId);
  }

  /** Focus the composer input. No-op until mounted. */
  export function focusInput(): void {
    impl?.focusInput();
  }

  /** Clear the composer's current content. No-op until mounted. */
  export function clearInput(): void {
    impl?.clearInput();
  }

  /** Read the composer's current plain-text value. Returns '' until mounted. */
  export function getComposerValue(): string {
    return impl?.getComposerValue() ?? '';
  }

  /** Read the composer textarea element. Returns null until mounted. */
  export function getEditorElement(): HTMLTextAreaElement | null {
    return impl?.getEditorElement() ?? null;
  }

  /** Replace a composer range and place focus after the inserted text. */
  export function insertAtRange(range: { start: number; end: number }, text: string): void {
    impl?.insertAtRange(range, text);
  }
</script>

<ChatImplementation
  bind:this={impl}
  {...rest}
  {conversation}
  {atBottom}
  {unreadCount}
  {newMessageIndicatorVisible}
  {hostQuestionDocked}
  class={mergedClassName}
  onatbottombindingchange={handleAtBottomBindingChange}
  onunreadcountbindingchange={handleUnreadCountBindingChange}
  onNewMessageIndicatorVisibleBindingChange={handleNewMessageIndicatorVisibleBindingChange}
  onHostQuestionDockedBindingChange={handleHostQuestionDockedBindingChange}
/>
