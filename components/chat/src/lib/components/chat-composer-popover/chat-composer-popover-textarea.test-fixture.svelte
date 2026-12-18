<script lang="ts">
  /**
   * A textarea composer for the popover's tests: it wires the popover's composer props the way a
   * host's textarea would, sends on Enter unless the popover took the key, and commits a selection
   * through `insertAtRange`, which reports the new value without an event.
   */
  import type { MessageInput } from '../chat/conversation-model.ts';
  import type { ChatComposerPopoverComposerProps } from './chat-composer-popover.types.ts';

  type Props = {
    composerProps: ChatComposerPopoverComposerProps;
    value: string;
    onSubmitted: (message: MessageInput) => void;
  };

  let { composerProps, value = $bindable(), onSubmitted }: Props = $props();
  let textarea = $state<HTMLTextAreaElement | null>(null);
  let form = $state<HTMLFormElement | null>(null);

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    composerProps.oncomposerkeydown(event);
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form?.requestSubmit();
    }
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    if (value.trim() === '') return;
    onSubmitted({ role: 'user', content: value.trim() });
    value = '';
  }

  /** Replace a range of the text, put the caret after it, and report the value with no event. */
  export function insertAtRange(range: { start: number; end: number }, text: string): void {
    if (textarea === null) return;
    textarea.setRangeText(text, range.start, range.end, 'end');
    value = textarea.value;
    composerProps.onComposerInput(value);
    textarea.focus();
  }
</script>

<form bind:this={form} onsubmit={handleSubmit}>
  <textarea
    bind:this={textarea}
    id="test-chat-input-editor"
    bind:value
    aria-label="Message"
    placeholder="Message"
    role={composerProps.composerRole}
    aria-expanded={composerProps.composerAriaExpanded}
    aria-controls={composerProps.composerAriaControls}
    aria-activedescendant={composerProps.composerAriaActiveDescendant}
    aria-autocomplete={composerProps.composerAriaAutocomplete}
    oninput={(event) => composerProps.onComposerInput(value, event)}
    onkeydown={handleKeyDown}
    onpointerup={composerProps.oncomposerselectionchange}
    onselect={composerProps.oncomposerselectionchange}
    onblur={composerProps.oncomposerblur}></textarea>
</form>
