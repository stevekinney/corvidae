<!--
  Runs of tool calls in a `Chat` for `unhydrated-chat-tool-calls.playwright.ts` (COR-3685): server
  HTML that a page opens with no script, and that the spec also hydrates in place. The window hooks
  let the spec add, finish and fail calls in the open run once it is hydrated.
-->
<script lang="ts">
  import {
    appendMessages,
    Chat,
    createConversation,
    type ChatAdapter,
    type ToolCallHost,
  } from '@lostgradient/chat';

  let {
    arrived = 0,
    onExpandedChange = () => undefined,
    table,
  }: {
    /** Calls that reached the first run before the page was hydrated. */
    arrived?: number;
    /** A transcript of two closed runs, the second its last message, with this many paragraphs. */
    table?: number | undefined;
    onExpandedChange?: (expanded: boolean) => void;
  } = $props();

  const adapter: ChatAdapter = {
    sendMessage: async () => undefined,
    describeToolCall: (call, result) => ({
      verb: result === undefined ? 'Reading' : 'Read',
      tense: result === undefined ? 'present' : 'past',
      detail: call.name.replaceAll('_', ' '),
      kind: 'search',
    }),
  };

  // As a host that opens a failed call in its own panel does: a `doomed` call turns into an
  // inspector's button when it fails.
  const toolCallHost: ToolCallHost = {
    facts: (id) =>
      id === 'inspect' ||
      added.some((entry) => entry.id === id && id.startsWith('doomed') && entry.outcome === 'error')
        ? { inspect: true }
        : undefined,
    onInspect: () => undefined,
  };

  let chat = $state<{ scrollToBottom: () => void }>();

  type Outcome = 'pending' | 'success' | 'error';

  function exchange(id: string, name: string, outcome: Outcome) {
    const asked = {
      role: 'tool-call' as const,
      content: '',
      toolCall: { id, name, arguments: { subject: `asked of ${id}` } },
    };
    if (outcome === 'pending') return [asked];
    return [
      asked,
      {
        role: 'tool-result' as const,
        content: '',
        toolResult:
          outcome === 'success'
            ? { callId: id, outcome, content: { answer: `answer of ${id}` } }
            : { callId: id, outcome, content: `${id} could not finish` },
      },
    ];
  }

  const paragraph = 'The order left the warehouse on Tuesday and is on its way. '.repeat(6);

  let added = $state<{ id: string; name: string; outcome: Outcome }[]>([]);
  let replies = $state(0);

  /** Ids that stay put as calls arrive, as a real transcript's do: a new id remounts its row. */
  function numbered(part: string) {
    let next = 0;
    return { randomId: () => `${part}-${next++}` };
  }

  const answers = () =>
    Array.from({ length: replies }, () => ({ role: 'assistant' as const, content: paragraph }));

  function twoRuns(paragraphs: number) {
    const run = (part: string, calls: number) =>
      Array.from({ length: calls }, (_, index) =>
        exchange(`${part}-${index}`, `${part}_${index}`, 'success'),
      ).flat();
    return appendMessages(
      createConversation({ id: 'chat-tool-calls' }),
      { role: 'user', content: 'Check the order.' },
      ...run('check', 6),
      ...Array.from({ length: paragraphs }, () => ({
        role: 'assistant' as const,
        content: paragraph,
      })),
      { role: 'user', content: 'Once more.' },
      ...run('verify', 8),
      ...answers(),
      numbered('table'),
    );
  }

  const conversation = $derived.by(() => {
    if (table !== undefined) return twoRuns(table);
    const before = appendMessages(
      createConversation({ id: 'chat-tool-calls' }),
      { role: 'user', content: 'Where is order 4471?' },
      { role: 'assistant', content: paragraph },
      { role: 'assistant', content: paragraph },
      numbered('before'),
    );
    const firstRun = appendMessages(
      before,
      { role: 'user', content: 'Check the order.' },
      ...exchange('lookup', 'lookup_order', 'success'),
      ...exchange('inspect', 'open_record', 'success'),
      ...exchange('read-1', 'read_file', 'success'),
      ...exchange('read-2', 'read_file', 'success'),
      ...exchange('read-3', 'read_file', 'success'),
      ...Array.from({ length: arrived }, (_, index) =>
        exchange(`early-${index}`, `check_${index}`, 'success'),
      ).flat(),
      ...added.flatMap(({ id, name, outcome }) => exchange(id, name, outcome)),
      numbered('first-run'),
    );
    return appendMessages(
      firstRun,
      { role: 'assistant', content: paragraph },
      { role: 'user', content: 'Ship it again.' },
      ...exchange('ship', 'ship_order', 'error'),
      { role: 'assistant', content: paragraph },
      ...answers(),
      numbered('after'),
    );
  });

  if (typeof window !== 'undefined') {
    Object.assign(window, {
      toolCalls: {
        add: (id: string, outcome: Outcome, name = id.replaceAll('-', '_')) => {
          added.push({ id, name, outcome });
        },
        settle: (id: string, outcome: Outcome) => {
          added = added.map((entry) => (entry.id === id ? { ...entry, outcome } : entry));
        },
        say: () => (replies += 1),
        toEnd: () => chat?.scrollToBottom(),
      },
    });
  }
</script>

<div style="block-size: 34rem;">
  <Chat
    bind:this={chat}
    id="unhydrated-tool-calls"
    {conversation}
    {adapter}
    {toolCallHost}
    {onExpandedChange}
    capabilities={{ attachments: false }}
  />
</div>
