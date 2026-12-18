<script lang="ts" module>
  export const title = 'Slash commands in Chat';
  export const description =
    'Wires ChatComposerPopover to Chat and commits selections through the public composer API.';
</script>

<script lang="ts">
  import {
    Chat,
    ChatComposerPopover,
    type ChatComposerPopoverSelection,
    createConversation,
  } from '@lostgradient/chat';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const popoverId = $derived(`${mountIdPrefix ?? uid}-slash-command`);
  const chatId = $derived(`${mountIdPrefix ?? uid}-chat`);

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

  // The example opens with a slash already typed, so the command list is on screen before anyone
  // touches the composer. The slash is written with the composer's public API, then reported to the
  // popover as an input event from the editor, as typing would, because the popover opens only from
  // an event that names the composer it follows.
  function typeSlashOnMount(
    node: HTMLElement,
    onComposerInput: (value: string, event?: Event) => void,
  ) {
    let frame = 0;
    function prefill() {
      const editor = node.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!editor) {
        frame = requestAnimationFrame(prefill);
        return;
      }
      chat?.setComposerValue('/');
      editor.addEventListener('input', (event) => onComposerInput('/', event), { once: true });
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
    frame = requestAnimationFrame(prefill);
    return () => cancelAnimationFrame(frame);
  }

  function handleSelect(selection: ChatComposerPopoverSelection<SlashCommand>) {
    const { start, end } = selection.range;
    chat?.setComposerValue(`${value.slice(0, start)}${selection.item.insert}${value.slice(end)}`);
    chat?.focusInput();
    selectedCommand = selection.item.label;
  }
</script>

<ChatComposerPopover id={popoverId} bind:value items={commands} onSelect={handleSelect}>
  {#snippet composer(composerProps)}
    <div
      style="height: 28rem;"
      {@attach (node) => typeSlashOnMount(node, composerProps.onComposerInput)}
    >
      <Chat
        bind:this={chat}
        id={chatId}
        {conversation}
        capabilities={{ attachments: false }}
        composerRole={composerProps.composerRole}
        composerAriaExpanded={composerProps.composerAriaExpanded}
        composerAriaControls={composerProps.composerAriaControls}
        composerAriaActiveDescendant={composerProps.composerAriaActiveDescendant}
        composerAriaAutocomplete={composerProps.composerAriaAutocomplete}
        onComposerInput={composerProps.onComposerInput}
        oncomposerkeydown={composerProps.oncomposerkeydown}
        oncomposerselectionchange={composerProps.oncomposerselectionchange}
        oncomposerblur={composerProps.oncomposerblur}
      />
    </div>
  {/snippet}
</ChatComposerPopover>

<p>Selected: {selectedCommand}</p>
