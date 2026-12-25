<script lang="ts">
  import { ChatInput, type MessageInput } from '@lostgradient/chat';

  // The sweep names the state it captures with `?fixture=`: `assertion` is the empty composer,
  // `formatted` holds Markdown the editor draws formatted, `disabled` is a disabled composer with a
  // draft, and `attachment` carries one attached file. Each state is put in place directly (the
  // value prop, and the composer's own `addFiles`), never by typing, on a page visible on load.
  const parameters = new URLSearchParams(globalThis.location.search);
  const fixtureName = parameters.get('fixture') ?? 'assertion';
  // `?drafts=1` makes this page a host that keeps the composer's draft, as a chat page does: every
  // edit is stored, and a reload puts the stored draft back. Off by default, so the sweep's states
  // never read storage.
  const keepsDrafts = parameters.get('drafts') === '1';
  // `?header=1` puts a row of the host's above the composer's fields, as the agent picker does.
  const showsHeader = parameters.get('header') === '1';
  // `?focus=1` asks the composer for focus as soon as it is bound, as a host does that fills it
  // with a prefill, before its editor has loaded.
  const asksForFocus = parameters.get('focus') === '1';
  const DRAFT_KEY = 'chat-composer-fixture-draft';

  const FORMATTED = [
    'Refund **order 4471** and *tell* the [customer](https://example.com) by `noon`:',
    '',
    '- check the shipping label',
    '- email the carrier',
    '',
    '> It arrived damaged.',
  ].join('\n');

  function initialValue(): string {
    if (keepsDrafts) return sessionStorage.getItem(DRAFT_KEY) ?? '';
    if (fixtureName === 'formatted') return FORMATTED;
    if (fixtureName === 'disabled') {
      const draft = 'A draft that waits while the composer is off';
      return parameters.get('long') === '1' ? Array(30).fill(draft).join('\n\n') : draft;
    }
    return '';
  }

  let value = $state(initialValue());
  let submitted = $state<string>();
  let composer = $state<ReturnType<typeof ChatInput>>();
  let attached = false;
  let focusAsked = $state(false);

  $effect(() => {
    if (fixtureName !== 'attachment' || composer === undefined || attached) return;
    attached = true;
    composer.addFiles([
      new File(['Order 4471 arrived with a crushed corner.\n'], 'damage-report.txt', {
        type: 'text/plain',
        lastModified: 0,
      }),
    ]);
  });

  $effect(() => {
    if (!asksForFocus || composer === undefined || focusAsked) return;
    focusAsked = true;
    composer.focus();
  });

  function keepDraft(draft: string): void {
    if (keepsDrafts) sessionStorage.setItem(DRAFT_KEY, draft);
  }

  function submit(message: MessageInput): void {
    submitted = typeof message.content === 'string' ? message.content : '';
    keepDraft('');
  }
</script>

{#snippet hostHeader()}
  <span data-testid="chat-composer-header">Echo image</span>
{/snippet}

<main
  class="chat-composer-fixture"
  data-testid="chat-composer-fixture"
  data-focus-asked={focusAsked || undefined}
>
  {#if submitted !== undefined}
    <pre class="chat-composer-fixture-sent" data-testid="chat-composer-submitted">{submitted}</pre>
  {/if}
  <ChatInput
    bind:this={composer}
    bind:value
    id="composer-fixture"
    placeholder="Message the agent"
    formattingToolbar
    header={showsHeader ? hostHeader : undefined}
    disabled={fixtureName === 'disabled'}
    sending={parameters.get('sending') === '1'}
    onComposerInput={keepDraft}
    onsubmit={submit}
  />
</main>

<style>
  .chat-composer-fixture {
    display: grid;
    align-content: end;
    gap: var(--cinder-space-3);
    min-block-size: 20rem;
    padding: var(--cinder-space-4);
    max-inline-size: 48rem;
    margin-inline: auto;
  }

  .chat-composer-fixture-sent {
    margin: 0;
    white-space: pre-wrap;
    font: inherit;
  }
</style>
