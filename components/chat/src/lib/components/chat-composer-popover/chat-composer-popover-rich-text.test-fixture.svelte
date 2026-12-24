<script lang="ts">
  /**
   * A `contenteditable` composer for the popover's tests, standing in for Chat's rich text editor:
   * it reports its text on each input, hands the popover its keys, and sends on Enter unless the
   * popover took the key.
   */
  import type { MessageInput } from '../chat/conversation-model.ts';
  import type { ChatComposerPopoverComposerProps } from './chat-composer-popover.types.ts';

  type Props = {
    composerProps: ChatComposerPopoverComposerProps;
    value: string;
    onSubmitted: (message: MessageInput) => void;
  };

  let { composerProps, value = $bindable(), onSubmitted }: Props = $props();
  let form = $state<HTMLFormElement | null>(null);

  function handleInput(event: Event & { currentTarget: HTMLDivElement }): void {
    value = event.currentTarget.textContent;
    composerProps.onComposerInput(value, event);
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    composerProps.onComposerKeyDown(event);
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
  }
</script>

<form bind:this={form} onsubmit={handleSubmit}>
  <div
    id="test-chat-input-editor"
    contenteditable="true"
    role="textbox"
    tabindex="0"
    aria-multiline="true"
    aria-label="Message"
    oninput={handleInput}
    onkeydown={handleKeyDown}
    onpointerup={composerProps.onComposerSelectionChange}
    onblur={composerProps.onComposerBlur}
  ></div>
</form>
