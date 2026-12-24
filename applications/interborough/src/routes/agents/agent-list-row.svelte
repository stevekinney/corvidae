<script lang="ts">
  /**
   * One agent of the list as Cinder's two-line row (board PageAgents, "Agents, /agents" and
   * "Phone, list"), the same parts in the same places on every row (owner, 2026-12-23). Line one is
   * the bold human name and, at the right, when the agent was last used; one never used says "No
   * chats yet" there, so the end of line one is never empty above a count. The identifier follows the name only when it says
   * something the name does not, as on Workflows. Line two is the description on one line, then the
   * chat count at the right. Most agents have no status, so no column is kept for one: "Waiting on
   * you" follows the name of an agent with a chat that waits on the person. A held-back agent says
   * nothing either, since its group is headed Unavailable. No avatar is drawn.
   *
   * The whole row is the link to the agent's page (a held-back agent has no page to open yet, so
   * its row is not a link). At the right a fixed slot holds the icon buttons, Memory, New chat and,
   * in a list with an agent that can be edited, Edit, so the time column lines up down the list. An
   * agent a disabled plugin holds back has no buttons and no slot: its group says why once, so the
   * row does not repeat it.
   * New chat stays focusable but inert, with its reason, for an agent that answers with a model
   * while no provider holds a key.
   *
   * On a phone a row is its name and when it was last used, then its status and its chat count, then
   * its description on at most two lines. A held-back agent has no count, so its description is line
   * two: the group's header says why the group is held back and has the one Enable and restart.
   */
  import { Button, StackedListItem, StatusDot, Tooltip } from '@lostgradient/cinder';
  import { Brain, MessageSquarePlus, Pencil } from '@lucide/svelte';

  import { AGENTS_COPY } from '~/src/application/copy/agents.ts';
  import { agentEditPath, agentMemoryPath, agentPath } from '~/src/lib/agent-paths.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { nameSaysIdentifier, rowStatus, type AgentRow } from './agent-list-model.ts';
  import { chatCountText, newChatPath } from './agent-presentation.ts';

  interface Props {
    row: AgentRow;
    /** The viewport is a phone: no buttons, the status on line two and no identifier. */
    phone: boolean;
    /** The time at the right of line one, or `undefined` while the chats are not counted or for a held-back agent with none. */
    activity: string | undefined;
    /** Whether the Bureau has counted the chats, so "No chats yet" is a fact and not a failed read. */
    countsKnown: boolean;
    /** Whether the list holds an agent that can be edited, so every row keeps room for Edit. */
    editSlot: boolean;
    /** Whether the agent answers with a model and no provider holds a key, so New chat cannot work yet. */
    chatBlocked: boolean;
  }

  let { row, phone, activity, countsKnown, editSlot, chatBlocked }: Props = $props();

  /** When an agent was last used, and nothing for one that never was: its count says so. */
  const time = $derived(row.usage?.lastChatAt == null ? undefined : activity);
  const status = $derived(countsKnown ? rowStatus(row) : undefined);
  const count = $derived(
    row.state === 'unavailable' && row.usage === undefined
      ? undefined
      : countsKnown
        ? chatCountText(row.usage)
        : undefined,
  );
  /** An agent never used has no date, so on a desktop its count ("No chats yet") stands in its place. */
  const countLeads = $derived(!phone && time === undefined && count !== undefined);
  const reasonId = $derived(`${row.id}-new-chat-reason`);
</script>

{#snippet statusWord()}
  {#if status === 'waiting'}
    <span data-testid="agent-needs-you"><StatusDot word="Waiting on you" size="sm" /></span>
  {:else}
    <span data-testid="agent-disabled"
      ><StatusDot status="neutral" label={AGENTS_COPY.row.disabled} size="sm" /></span
    >
  {/if}
{/snippet}

{#snippet titleLine()}
  <span class="ib-agent-row__title">
    <span class="ib-agent-name">{row.title}</span>
    {#if !phone && !nameSaysIdentifier(row.title, row.id)}<code
        class="ib-agent-id"
        data-testid="agent-identifier">{row.id}</code
      >{/if}
  </span>
{/snippet}

{#snippet timeText()}
  {#if countLeads}
    <span data-testid="agent-chat-count">{count}</span>
  {:else}
    <span data-testid="agent-last-chat">{time}</span>
  {/if}
{/snippet}

{#snippet description()}
  <span
    class="ib-agent-row__description"
    data-lines={phone ? '2' : undefined}
    data-testid="agent-description">{row.description ?? ''}</span
  >
{/snippet}

{#snippet lineTwo()}
  <span class="ib-agent-row__line-two">
    {#if !phone || count === undefined}{@render description()}{/if}
    {#if count !== undefined && !countLeads}
      <span class="ib-agent-row__count" data-testid="agent-chat-count">{count}</span>
    {/if}
    {#if !phone && row.codex}<span class="ib-agent-row__count">Codex</span>{/if}
  </span>
{/snippet}

{#snippet actionSlot()}
  {#if row.state !== 'unavailable'}
    <span class="ib-agent-row__actions" data-edit-slot={editSlot ? '' : undefined}>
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
      {:else if editSlot}
        <span class="ib-agent-row__no-edit" aria-hidden="true"></span>
      {/if}
    </span>
  {/if}
{/snippet}

<!-- A held-back agent has no page to open yet: its address is not an agent the Bureau lists, so the
     row is not a link, and the only way on is its group's Enable and restart. -->
{#if row.state === 'unavailable'}
  <StackedListItem
    lines
    tooltip={row.title}
    wrapMeta={phone}
    data-agent={row.id}
    data-state={row.state}
    {...time === undefined && !countLeads ? {} : { time: timeText }}
  >
    {#snippet title()}{@render titleLine()}{/snippet}
    {#snippet meta()}{@render lineTwo()}{/snippet}
  </StackedListItem>
{:else}
  <StackedListItem
    lines
    href={router.href(agentPath(row.id))}
    tooltip={row.title}
    wrapMeta={phone}
    data-agent={row.id}
    data-state={row.state}
    {...status === undefined ? {} : phone ? { status: statusWord } : { badge: statusWord }}
    {...time === undefined && !countLeads ? {} : { time: timeText }}
    {...phone ? {} : { trailing: actionSlot }}
    {...phone && count !== undefined && row.description ? { detail: description } : {}}
  >
    {#snippet title()}{@render titleLine()}{/snippet}
    {#snippet meta()}{@render lineTwo()}{/snippet}
  </StackedListItem>
{/if}
