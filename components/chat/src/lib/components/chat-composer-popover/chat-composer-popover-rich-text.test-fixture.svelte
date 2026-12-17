<script lang="ts">
  /**
   * A `contenteditable` composer for the popover's tests, standing in for Chat's rich text editor:
   * it reports its text on each input and hands the popover its keys.
   */
  import type { ChatComposerPopoverComposerProps } from './chat-composer-popover.types.ts';

  type Props = {
    composerProps: ChatComposerPopoverComposerProps;
    value: string;
  };

  let { composerProps, value = $bindable() }: Props = $props();

  function handleInput(event: Event & { currentTarget: HTMLDivElement }): void {
    value = event.currentTarget.textContent;
    composerProps.onComposerInput(value, event);
  }
</script>

<div
  id="test-chat-input-editor"
  contenteditable="true"
  role="textbox"
  tabindex="0"
  aria-multiline="true"
  aria-label="Message"
  oninput={handleInput}
  onkeydown={composerProps.oncomposerkeydown}
  onpointerup={composerProps.oncomposerselectionchange}
  onblur={composerProps.oncomposerblur}
></div>
