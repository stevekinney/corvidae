<script lang="ts" module>
  import type { ConversationHistory } from '../conversation-model.ts';

  export type ExportFormat = 'markdown' | 'json';

  export interface ConversationExportActionsProps {
    /** Required unique ID for SSR stability and accessibility */
    id: string;
    /** The conversation to export */
    conversation: ConversationHistory;
    /** Called when export succeeds */
    onexported?: (format: ExportFormat) => void;
    /** Called when export fails (clipboard error) */
    onexportfailed?: (format: ExportFormat, error: string) => void;
    /** Additional CSS classes */
    class?: string;
  }
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { stringifyOrNull } from '@lostgradient/foundation/utilities/stringify.ts';
  import { Dropdown, Check, Copy, FileCode, FileText } from '@lostgradient/cinder';
  import { createCopyState } from '@lostgradient/foundation/utilities/copy-state.svelte.ts';
  import { getMessages, messagesToMarkdown } from '../utilities/index.ts';

  let {
    id,
    conversation,
    onexported,
    onexportfailed,
    class: className,
  }: ConversationExportActionsProps = $props();

  const copyState = createCopyState<ExportFormat>();

  /**
   * Exports the conversation as Markdown.
   * Uses the browser-compatible messagesToMarkdown helper (no Node.js APIs).
   */
  async function handleExportMarkdown(): Promise<void> {
    const messages = getMessages(conversation, { includeHidden: false });
    const markdown = messagesToMarkdown(messages);

    const succeeded = await copyState.trigger('markdown', markdown);
    if (succeeded) {
      onexported?.('markdown');
    } else {
      onexportfailed?.('markdown', 'Clipboard access denied. Please copy manually.');
    }
  }

  /**
   * Exports the conversation as JSON.
   * Includes schema version and strips transient metadata.
   */
  async function handleExportJSON(): Promise<void> {
    // Get messages without hidden ones, strip transient metadata
    const messages = getMessages(conversation, { includeHidden: false });
    const cleanedMessages = messages.map((message) => {
      // Strip transient metadata (keys starting with _) from message metadata
      if (message.metadata) {
        const cleanedMetadata: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(message.metadata)) {
          if (!key.startsWith('_')) {
            cleanedMetadata[key] = value;
          }
        }
        return {
          ...message,
          metadata: Object.keys(cleanedMetadata).length > 0 ? cleanedMetadata : undefined,
        };
      }
      return message;
    });

    const exportData = {
      schemaVersion: '1.0',
      exportedAt: new Date().toISOString(),
      conversationId: conversation.id,
      messages: cleanedMessages,
    };

    // Guard against circular references or other JSON serialization failures
    const json = stringifyOrNull(exportData);
    if (json === null) {
      onexportfailed?.('json', 'Failed to serialize conversation data');
      return;
    }

    const succeeded = await copyState.trigger('json', json);
    if (succeeded) {
      onexported?.('json');
    } else {
      onexportfailed?.('json', 'Clipboard access denied. Please copy manually.');
    }
  }

  const formatLabels: Record<ExportFormat, string> = {
    markdown: 'Markdown',
    json: 'JSON',
  };
</script>

<div class={classNames('conversation-export-actions', className)}>
  <!-- Screen reader announcement for copy success -->
  <div class="cinder-sr-only" aria-live="polite" aria-atomic="true">
    {#if copyState.copiedKey}
      Copied as {formatLabels[copyState.copiedKey]}
    {/if}
  </div>

  <Dropdown {id}>
    <Dropdown.Trigger class="export-trigger" aria-label="Copy conversation">
      <Copy class="cinder-icon-sm" />
      <span class="export-trigger-label">Copy</span>
    </Dropdown.Trigger>
    <Dropdown.Menu>
      <!-- Markdown export -->
      <Dropdown.Item onclick={handleExportMarkdown}>
        {#if copyState.copiedKey === 'markdown'}
          <Check class="cinder-icon-sm export-icon-success" />
        {:else}
          <FileText class="cinder-icon-sm" />
        {/if}
        <span>Copy as {formatLabels.markdown}</span>
        {#if copyState.copiedKey === 'markdown'}
          <span class="copied-label">Copied!</span>
        {/if}
      </Dropdown.Item>

      <!-- JSON export -->
      <Dropdown.Item onclick={handleExportJSON}>
        {#if copyState.copiedKey === 'json'}
          <Check class="cinder-icon-sm export-icon-success" />
        {:else}
          <FileCode class="cinder-icon-sm" />
        {/if}
        <span>Copy as {formatLabels.json}</span>
        {#if copyState.copiedKey === 'json'}
          <span class="copied-label">Copied!</span>
        {/if}
      </Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
</div>

<style>
  .conversation-export-actions {
    display: flex;
    align-items: center;
  }

  /* The trigger names itself ("Copy") beside its glyph and chevron, so a reader is not left to guess
   * what a bare copy icon with an arrow opens. */
  .conversation-export-actions :global(.export-trigger) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--cinder-space-1);
    /* The height of a small control, which is 44px under a coarse pointer. */
    min-inline-size: var(--cinder-control-height-sm);
    min-block-size: var(--cinder-control-height-sm);
    padding: var(--cinder-space-1-5) var(--cinder-space-2);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    background: transparent;
    border: none;
    border-radius: var(--cinder-radius-sm);
    cursor: pointer;
    transition: background-color var(--cinder-duration-fast) var(--cinder-ease-standard);
  }

  @media (hover: hover) {
    .conversation-export-actions :global(.export-trigger:hover) {
      background: var(--cinder-surface-hover);
    }
  }

  .conversation-export-actions :global(.export-trigger:focus-visible) {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  @media (forced-colors: active) {
    .conversation-export-actions :global(.export-trigger:focus-visible) {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: 3px;
    }
  }

  .export-icon-success {
    color: var(--cinder-status-success-text);
  }

  .copied-label {
    margin-inline-start: auto;
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    color: var(--cinder-status-success-text);
    font-weight: var(--cinder-font-medium);
  }
</style>
