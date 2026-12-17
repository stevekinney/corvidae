<script lang="ts" module>
  export type TestComposerCommand = {
    value: string;
    label: string;
    description?: string;
    keywords?: string[];
    disabled?: boolean;
  };
</script>

<script lang="ts">
  import type { MessageInput } from '../chat/conversation-model.ts';
  import RichTextComposer from './chat-composer-popover-rich-text.test-fixture.svelte';
  import TextareaComposer from './chat-composer-popover-textarea.test-fixture.svelte';
  import ChatComposerPopover from './chat-composer-popover.svelte';
  import type {
    ChatComposerPopoverSelection,
    ChatComposerPopoverSource,
  } from './chat-composer-popover.types.ts';

  type Props = {
    commands?: TestComposerCommand[];
    sources?: ChatComposerPopoverSource<TestComposerCommand>[];
    initialValue?: string;
    onSelected?: (selection: ChatComposerPopoverSelection<TestComposerCommand>) => void;
    onDismissed?: () => void;
    onSubmitted?: (message: MessageInput) => void;
    replaceWithSelectedCommand?: boolean;
    replaceWithSelectedCommandImperatively?: boolean;
    throwOnSelected?: boolean;
    /** A `contenteditable` composer, as Chat's rich text editor is, in place of the textarea. */
    richText?: boolean;
  };

  let {
    commands: commandItems,
    sources = [],
    initialValue = '',
    onSelected = () => {},
    onDismissed = () => {},
    onSubmitted = () => {},
    replaceWithSelectedCommand = false,
    replaceWithSelectedCommandImperatively = false,
    throwOnSelected = false,
    richText = false,
  }: Props = $props();
  const commands = $derived(
    commandItems ?? [
      { value: 'help', label: 'Help', description: 'Show help' },
      { value: 'new', label: 'New conversation', description: 'Start over' },
      { value: 'tools', label: 'Tools', description: 'Manage tools' },
      { value: 'stop', label: 'Stop', description: 'Stop generation' },
    ],
  );

  function initialComposerValue(): string {
    return initialValue;
  }

  let value = $state(initialComposerValue());
  let composerApi = $state<
    | {
        insertAtRange: (range: { start: number; end: number }, text: string) => void;
      }
    | undefined
  >(undefined);

  function handleSelected(selection: ChatComposerPopoverSelection<TestComposerCommand>): void {
    onSelected(selection);
    if (throwOnSelected) {
      throw new Error('Selection failed');
    }
    if (replaceWithSelectedCommand) {
      value = `/${selection.item.value}`;
    }
    if (replaceWithSelectedCommandImperatively) {
      composerApi?.insertAtRange(selection.range, `/${selection.item.value}`);
    }
  }
</script>

<ChatComposerPopover
  id="test-composer-popover"
  bind:value
  items={commands}
  {sources}
  onSelect={handleSelected}
  onDismiss={onDismissed}
>
  {#snippet composer(composerProps)}
    {#if richText}
      <RichTextComposer bind:value {composerProps} {onSubmitted} />
    {:else}
      <TextareaComposer bind:this={composerApi} bind:value {composerProps} {onSubmitted} />
    {/if}
  {/snippet}

  {#snippet item({ item })}
    <span>{item.label}</span>
  {/snippet}

  {#snippet empty()}
    <span>No matches</span>
  {/snippet}
</ChatComposerPopover>

<button type="button" data-testid="outside">Outside</button>
<button type="button" data-testid="external-clear" onclick={() => (value = '')}
  >External clear</button
>
