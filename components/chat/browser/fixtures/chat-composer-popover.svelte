<script lang="ts">
  import {
    ChatComposerPopover,
    type ChatComposerPopoverSelection,
    Chat,
    createConversation,
  } from '@lostgradient/chat';

  type SlashCommand = {
    value: string;
    label: string;
    description: string;
    insert: string;
    keywords?: string[];
  };

  const commands: SlashCommand[] = [
    {
      value: 'help',
      label: 'Help',
      description: 'Show available assistant commands',
      insert: '/help ',
      keywords: ['docs', 'support'],
    },
    {
      value: 'new',
      label: 'New conversation',
      description: 'Start a fresh thread',
      insert: '/new ',
      keywords: ['reset', 'fresh'],
    },
    {
      value: 'tools',
      label: 'Tools',
      description: 'Open tool controls',
      insert: '/tools ',
      keywords: ['integrations', 'actions'],
    },
    {
      value: 'stop',
      label: 'Stop',
      description: 'Stop the current response',
      insert: '/stop',
      keywords: ['cancel', 'halt'],
    },
  ];

  let value = $state('');
  let selectedCommand = $state('None');
  let chat: ReturnType<typeof Chat> | undefined;
  const conversation = createConversation({ id: 'composer-popover-example' });

  function handleSelect(selection: ChatComposerPopoverSelection<SlashCommand>) {
    const current = chat?.getComposerValue() ?? '';
    chat?.setComposerValue(
      `${current.slice(0, selection.range.start)}${selection.item.insert}${current.slice(selection.range.end)}`,
    );
    chat?.focusInput();
    selectedCommand = selection.item.label;
  }
</script>

<ChatComposerPopover id="slash-command" bind:value items={commands} onSelect={handleSelect}>
  {#snippet composer(composerProps)}
    <div class="composer-div">
      <Chat
        bind:this={chat}
        id="chat"
        {conversation}
        capabilities={{ attachments: false }}
        composerRole={composerProps.composerRole}
        composerAriaExpanded={composerProps.composerAriaExpanded}
        composerAriaControls={composerProps.composerAriaControls}
        composerAriaActiveDescendant={composerProps.composerAriaActiveDescendant}
        composerAriaAutocomplete={composerProps.composerAriaAutocomplete}
        onComposerInput={composerProps.onComposerInput}
        onComposerKeyDown={composerProps.onComposerKeyDown}
        onComposerSelectionChange={composerProps.onComposerSelectionChange}
        onComposerBlur={composerProps.onComposerBlur}
      />
    </div>
  {/snippet}
</ChatComposerPopover>

<p>Selected: {selectedCommand}</p>

<style>
  .composer-div {
    height: 28rem;
  }
</style>
