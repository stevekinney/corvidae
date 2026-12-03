<script lang="ts">
  /**
   * What a new chat offers under its composer: a "Try" row of the prompts the agent suggests (a
   * prompt fills the composer and sends nothing), and an "Or chat with" row of the other agents with
   * their avatars, so a fresh host says what it can do. Choosing an agent here selects the same
   * agent as the pill inside the composer. The prompts are left out while the composer is blocked,
   * because they would fill a box that cannot send; the other agents stay, since choosing one is the
   * way out. The selected agent is not repeated; with no agent selected, the row is every agent.
   */
  import { Avatar, Button } from '@lostgradient/cinder';

  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { isOfferedInChat } from '~/src/lib/agent-visibility.ts';
  import type { AgentSummary } from '~/src/lib/bureau-client.ts';
  import { keyedByOccurrence } from '~/src/lib/list-keys.ts';
  import { examplePrompts } from './new-chat.ts';
  import { agentAvatarName, agentTone } from './session-groups.ts';

  interface NewChatChoicesProps {
    /** The agents a chat can start with. */
    agents: readonly AgentSummary[];
    /** The agent the chat is with, or `undefined` when the Bureau does not list it. */
    selected: string | undefined;
    /** Whether the composer is a blocked row, which cannot take a prompt. */
    blocked: boolean;
    onChoose: (agentName: string) => void;
    onExample: (prompt: string) => void;
    /** Called with whether the last agent is cut off by the end of the scroll box. */
    onMoreChange?: ((more: boolean) => void) | undefined;
  }

  let { agents, selected, blocked, onChoose, onExample, onMoreChange }: NewChatChoicesProps =
    $props();

  const current = $derived(agents.find((agent) => agent.name === selected));
  // A hidden agent is not offered here either; the selected agent is left out because it is shown.
  const others = $derived(
    agents.filter((agent) => agent.name !== selected && isOfferedInChat(agent)),
  );
  const prompts = $derived(
    keyedByOccurrence(
      blocked || current === undefined ? [] : examplePrompts(current),
      (prompt) => prompt,
    ),
  );

  // The agents sit in the chat's scroll box above a docked composer, so on a short or busy phone
  // (offline adds a banner and a drawer) the last of them is under the box's end with nothing to say
  // so: the edge fade is polish over blank space between rows, and an overlay scroll bar is hidden.
  // While the last agent is not whole in view the page is told, and draws the cue in a band of its
  // own above the composer: outside the scroll box, so it covers none of the choices at rest.
  const setMore = (value: boolean): void => onMoreChange?.(value);

  const lastAgentIn = (container: Element): HTMLElement | undefined =>
    Array.from(container.querySelectorAll<HTMLElement>('[data-agent]')).at(-1);

  /** The nearest ancestor that scrolls, which the last agent is measured against. */
  function scrollBoxOf(node: HTMLElement): HTMLElement | null {
    for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') return parent;
    }
    return null;
  }

  function watchEnd(container: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') return;
    $effect(() => {
      // Watch the last agent again when the agents change.
      void others.length;
      const last = lastAgentIn(container);
      if (last === undefined) {
        setMore(false);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.at(-1);
          if (entry !== undefined) setMore(entry.intersectionRatio < 0.99);
        },
        { root: scrollBoxOf(container), threshold: [0, 0.25, 0.5, 0.75, 1] },
      );
      observer.observe(last);
      // An agent the box's end cuts in half is not drawn at rest (`data-clipped`, hidden but still
      // taking its room), so the list ends on a whole chip under the fade; it appears whole as it
      // scrolls in.
      const clipObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const { target, rootBounds } = entry;
            if (!(target instanceof HTMLElement) || rootBounds === null) continue;
            target.toggleAttribute(
              'data-clipped',
              entry.intersectionRatio < 0.99 && entry.boundingClientRect.bottom > rootBounds.bottom,
            );
          }
        },
        { root: scrollBoxOf(container), threshold: [0, 0.25, 0.5, 0.75, 1] },
      );
      for (const agent of container.querySelectorAll<HTMLElement>('[data-agent]')) {
        clipObserver.observe(agent);
      }
      return () => {
        observer.disconnect();
        clipObserver.disconnect();
        setMore(false);
      };
    });
  }
</script>

<div class="ib-new-chat-choices" data-testid="new-chat-choices" {@attach watchEnd}>
  {#if prompts.length > 0}
    <div
      class="ib-new-chat-choices__row ib-new-chat-choices__row--prompts"
      role="group"
      aria-label={CHAT_COPY.newChatWelcome.promptsLabel}
      data-testid="agent-prompts"
    >
      <span class="ib-new-chat-choices__lead" aria-hidden="true"
        >{CHAT_COPY.newChatWelcome.promptsLead}</span
      >
      {#each prompts as { key, item: prompt } (key)}
        <Button
          type="button"
          variant="soft"
          size="sm"
          class="ib-new-chat-choices__prompt"
          onclick={() => onExample(prompt)}>{prompt}</Button
        >
      {/each}
    </div>
  {/if}
  {#if others.length > 0}
    <div
      class="ib-new-chat-choices__row"
      role="group"
      aria-label={CHAT_COPY.newChatWelcome.otherAgents}
      data-testid="other-agents"
    >
      <span class="ib-new-chat-choices__lead" aria-hidden="true"
        >{CHAT_COPY.newChatWelcome.otherAgents}</span
      >
      {#each others as agent (agent.name)}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="ib-new-chat-choices__agent"
          data-agent={agent.name}
          onclick={() => onChoose(agent.name)}
        >
          <Avatar
            class="ib-chat-avatar"
            size="xs"
            name={agentAvatarName(agentLabel(agent.name, agents))}
            alt=""
            data-tone={agentTone(agent.name)}
          />
          {agentLabel(agent.name, agents)}
        </Button>
      {/each}
    </div>
  {/if}
</div>
