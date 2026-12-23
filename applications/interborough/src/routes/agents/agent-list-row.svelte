<script lang="ts">
  /**
   * One agent of the list as Cinder's status-first two-line row (board PageAgents, "Agents,
   * /agents" and "Phone, list"). Line one is the bold human name, the identifier once in small
   * monospace, and when the agent was last used at the right. Line two is the description on one
   * line, then the chat count at the right (and "Built in" after it for an agent the host ships).
   * The status column is empty for an agent that can run, says "Waiting on you" for one with a chat
   * that waits on the person, and says "Unavailable" in neutral for one its plugin holds back. No
   * avatar is drawn.
   *
   * The whole row is the link to the agent's page (a held-back agent has no page to open yet, so
   * its row is not a link). At the right a fixed slot holds three icon
   * buttons, Memory, New chat and Edit, so the time column lines up whether or not an agent has an
   * editor. An agent a disabled plugin holds back has no buttons and no slot: its group says why
   * once, so the row does not repeat it.
   * New chat stays focusable but inert, with its reason, for an agent that answers with a model
   * while no provider holds a key.
   *
   * On a phone a row is its name and when it was last used, then its status and its chat count. The
   * buttons, the identifier and "Built in" are on the agent's page. An agent never used says
   * what it does in place of a count, as a held-back one does: the group's header says why
   * the group is held back and has the one Enable and restart (owner, 2026-12-23).
   */
  import { Button, StackedListItem, StatusDot, Tooltip } from '@lostgradient/cinder';
  import { Brain, MessageSquarePlus, Pencil } from '@lucide/svelte';

  import { AGENTS_COPY } from '~/src/application/copy/agents.ts';
  import { agentEditPath, agentMemoryPath, agentPath } from '~/src/lib/agent-paths.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { rowStatus, type AgentRow } from './agent-list-model.ts';
  import { chatCountText, newChatPath } from './agent-presentation.ts';

  interface Props {
    row: AgentRow;
    /** The viewport is a phone: no buttons, the status on line two and no identifier. */
    phone: boolean;
    /** The time at the right of line one, or `undefined` while the chats are not counted or for a held-back agent with none. */
    activity: string | undefined;
    /** Whether the Bureau has counted the chats, so "No chats yet" is a fact and not a failed read. */
    countsKnown: boolean;
    /** Whether the agent answers with a model and no provider holds a key, so New chat cannot work yet. */
    chatBlocked: boolean;
  }

  let { row, phone, activity, countsKnown, chatBlocked }: Props = $props();

  /** A phone says when an agent was last used, and nothing for one that never was. */
  const time = $derived(phone && row.usage?.lastChatAt == null ? undefined : activity);
  const status = $derived(countsKnown || row.state === 'unavailable' ? rowStatus(row) : undefined);
  const count = $derived(
    row.state === 'unavailable' && row.usage === undefined
      ? undefined
      : countsKnown
        ? chatCountText(row.usage)
        : undefined,
  );
  /** An agent never chatted with: a phone's row says what it does in place of "No chats yet". */
  const unused = $derived(count !== undefined && (row.usage?.count ?? 0) === 0);
  const reasonId = $derived(`${row.id}-new-chat-reason`);
</script>

{#snippet statusWord()}
  {#if status === 'waiting'}
    <span data-testid="agent-needs-you"><StatusDot word="Waiting on you" size="sm" /></span>
  {:else if status === 'disabled'}
    <span data-testid="agent-disabled"
      ><StatusDot status="neutral" label={AGENTS_COPY.row.disabled} size="sm" /></span
    >
  {:else}
    <StatusDot word="Unavailable" size="sm" />
  {/if}
{/snippet}

{#snippet titleLine()}
  <span class="ib-agent-row__title">
    <span class="ib-agent-name">{row.title}</span>
    {#if !phone}<code class="ib-agent-id" data-testid="agent-identifier">{row.id}</code>{/if}
  </span>
{/snippet}

{#snippet timeText()}
  <span data-testid="agent-last-chat">{time}</span>
{/snippet}

{#snippet lineTwo()}
  <span class="ib-agent-row__line-two">
    {#if phone && row.state !== 'unavailable' && !(unused && row.description)}
      {#if count !== undefined}
        <span data-testid="agent-chat-count">{count}</span>
      {/if}
    {:else if phone}
      <span class="ib-agent-row__description" data-testid="agent-description"
        >{row.description ?? ''}</span
      >
    {:else}
      <span class="ib-agent-row__description" data-testid="agent-description"
        >{row.description ?? ''}</span
      >
      {#if count !== undefined}
        <span class="ib-agent-row__count">
          <span data-testid="agent-chat-count">{count}</span>
          {#if row.codex}
            <span class="ib-agent-row__origin">Codex</span>
          {:else if row.builtIn}
            <span class="ib-agent-row__origin" data-testid="agent-built-in"
              >{AGENTS_COPY.row.builtIn}</span
            >
          {/if}
        </span>
      {:else if row.codex}
        <span>Codex</span>
      {/if}
    {/if}
  </span>
{/snippet}

{#snippet actionSlot()}
  {#if row.state !== 'unavailable'}
    <span class="ib-agent-row__actions">
      <Tooltip text={AGENTS_COPY.row.memoryOf(row.title)}>
        <Button
          href={router.href(agentMemoryPath(row.id))}
          variant="ghost"
          size="sm"
          iconOnly
          aria-label={AGENTS_COPY.row.memoryOf(row.title)}
          mutating
          data-testid="agent-memory"
        >
          <Brain size={16} aria-hidden="true" />
        </Button>
      </Tooltip>
      {#if chatBlocked}
        <span id={reasonId} class="cinder-sr-only">{AGENTS_COPY.row.connectToChat}</span>
        <Tooltip text={AGENTS_COPY.row.connectToChat}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={AGENTS_COPY.row.newChatWith(row.title)}
            aria-disabled="true"
            aria-describedby={reasonId}
            mutating
            data-testid="agent-new-chat"
            onclick={(event) => event.preventDefault()}
          >
            <MessageSquarePlus size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      {:else if row.state !== 'disabled'}
        <Tooltip text={AGENTS_COPY.row.newChatWith(row.title)}>
          <Button
            href={router.href(newChatPath(row.id))}
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={AGENTS_COPY.row.newChatWith(row.title)}
            mutating
            data-testid="agent-new-chat"
          >
            <MessageSquarePlus size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      {/if}
      {#if row.editable}
        <Tooltip text={AGENTS_COPY.row.editAgent(row.title)}>
          <Button
            href={router.href(agentEditPath(row.id))}
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={AGENTS_COPY.row.editAgent(row.title)}
            data-testid="agent-edit"
          >
            <Pencil size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      {:else}
        <span class="ib-agent-row__no-edit" aria-hidden="true"></span>
      {/if}
    </span>
  {/if}
{/snippet}

<!-- A held-back agent has no page to open yet: its address is not an agent the Bureau lists, so the
     row is not a link, and the only way on is its group's Enable and restart. -->
{#if row.state === 'unavailable'}
  <StackedListItem
    tooltip={row.title}
    wrapMeta={phone}
    data-agent={row.id}
    data-state={row.state}
    {...status === undefined || phone ? {} : { status: statusWord }}
    {...time === undefined ? {} : { time: timeText }}
  >
    {#snippet title()}{@render titleLine()}{/snippet}
    {#snippet meta()}{@render lineTwo()}{/snippet}
  </StackedListItem>
{:else}
  <StackedListItem
    href={router.href(agentPath(row.id))}
    tooltip={row.title}
    wrapMeta={phone}
    data-agent={row.id}
    data-state={row.state}
    {...status === undefined ? {} : { status: statusWord }}
    {...time === undefined ? {} : { time: timeText }}
    {...phone ? {} : { trailing: actionSlot }}
  >
    {#snippet title()}{@render titleLine()}{/snippet}
    {#snippet meta()}{@render lineTwo()}{/snippet}
  </StackedListItem>
{/if}
