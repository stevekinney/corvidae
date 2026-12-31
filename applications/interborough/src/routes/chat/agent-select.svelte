<script lang="ts">
  /**
   * The agent a new chat is with, at the top of the composer: a ghost listbox select, so it reads as
   * part of the surface, with the agent's avatar before its name and, in the list, the sentence it
   * is described by. An agent that runs on a model says it needs a provider when none is connected,
   * since it could not answer. The agent is chosen from here until the first message is sent; the
   * session then fixes it.
   */
  import { Avatar, Link, Select } from '@lostgradient/cinder';

  import { CHAT_AGENT_RECOVERY_COPY } from '~/src/application/copy/chat-agent-recovery.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { agentNeedsProvider } from '~/src/application/first-run.ts';
  import type { AgentListing } from '~/src/lib/agent-definitions.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { pluginOfAgent } from '~/src/lib/agent-paths.ts';
  import { isOfferedInChat } from '~/src/lib/agent-visibility.ts';
  import type { AgentSummary } from '~/src/lib/bureau-client.ts';
  import { agentAvatarName, agentTone } from './session-groups.ts';

  interface AgentSelectProps {
    /** The agents a chat can start with. */
    agents: readonly AgentSummary[];
    /** The agent the chat is with, or `undefined` when the Bureau does not list it. */
    value: string | undefined;
    /** Whether any provider holds a key. `undefined` until the host has answered. */
    providerConnected: boolean | undefined;
    /** Whether the choice is closed: the first message is on its way, and the agent is fixed. */
    disabled?: boolean;
    /** Plugin agents the Bureau says cannot run until their disabled plugin is enabled and restarted. */
    unavailableAgents?: readonly AgentListing[];
    /** Opens the existing confirmed enable-and-restart flow for a disabled plugin, when allowed. */
    onEnablePlugin?: (pluginName: string) => void;
    onChange: (agentName: string) => void;
  }

  let {
    agents,
    value,
    providerConnected,
    disabled = false,
    unavailableAgents = [],
    onEnablePlugin,
    onChange,
  }: AgentSelectProps = $props();

  const isUnavailableAgentOffered = (agent: AgentListing): boolean =>
    isOfferedInChat(
      agent.visibility === 'hidden' ? { name: agent.id, visibility: 'hidden' } : { name: agent.id },
    );

  // A hidden agent (a plugin's `visibility: 'hidden'`) is not offered, unless the chat is already
  // with it, so the select keeps showing the agent it is with.
  const options = $derived([
    ...agents
      .filter((agent) => isOfferedInChat(agent, value))
      .map((agent) => ({
        value: agent.name,
        label: agentLabel(agent.name, agents),
        // An agent with no description shows its name and, muted beside it, that it has none.
        description: agent.description ?? CHAT_COPY.agentSelect.noDescription,
        ...(providerConnected === false && agentNeedsProvider(agent)
          ? { note: CHAT_COPY.agentSelect.needsProvider }
          : {}),
      })),
    // Definitions are the Bureau's source of truth for disabled-plugin agents: they are not in
    // `agents`, because no chat can start with them. Hidden agents remain governed by the normal
    // catalog predicate above; a definition never makes an available hidden agent visible.
    ...unavailableAgents
      .filter((agent) => agent.state === 'unavailable' && isUnavailableAgentOffered(agent))
      .map((agent) => ({
        value: agent.id,
        label: agentLabel(agent.name, undefined),
        description: agent.unavailable?.message ?? CHAT_AGENT_RECOVERY_COPY.unavailable,
        disabled: true,
        group: 'unavailable',
      })),
  ]);
  const listed = $derived(value !== undefined && agents.some((agent) => agent.name === value));
  const unavailablePlugins = $derived([
    ...new Set(
      unavailableAgents
        .filter((agent) => agent.state === 'unavailable' && isUnavailableAgentOffered(agent))
        .flatMap((agent) => {
          const plugin = pluginOfAgent(agent.id);
          return plugin === null ? [] : [plugin];
        }),
    ),
  ]);
  // A footer names one concrete action. With several unavailable plugins, keep the unavailable
  // rows useful without guessing which one a person meant to enable.
  const footerPlugin = $derived(
    unavailablePlugins.length === 1 && onEnablePlugin !== undefined
      ? unavailablePlugins[0]
      : undefined,
  );
</script>

{#snippet enableFooter()}
  {#if footerPlugin !== undefined}
    <Link
      href="#enable-plugin"
      onclick={(event) => {
        event.preventDefault();
        onEnablePlugin?.(footerPlugin);
      }}>{CHAT_AGENT_RECOVERY_COPY.enablePlugin(agentLabel(footerPlugin, undefined))}</Link
    >
  {/if}
{/snippet}

<div class="ib-agent-select">
  <Select
    id="weft-chat-agent"
    tone="accent"
    label={CHAT_COPY.agentLabel}
    labelVisible={false}
    variant="ghost"
    {disabled}
    presentation="listbox"
    size="sm"
    placeholder={CHAT_COPY.agentPlaceholder}
    {options}
    {...footerPlugin === undefined ? {} : { footer: enableFooter }}
    {...unavailablePlugins.length > 0
      ? {
          groups: [
            { name: 'unavailable', heading: CHAT_AGENT_RECOVERY_COPY.unavailable, divided: true },
          ],
        }
      : {}}
    {...listed && value !== undefined ? { value } : {}}
    onValueChange={onChange}
  >
    {#snippet leading(option)}
      <Avatar
        class="ib-agent-select__avatar ib-chat-avatar"
        size="xs"
        name={agentAvatarName(option.label)}
        alt=""
        data-tone={agentTone(option.value)}
      />
    {/snippet}
  </Select>
</div>
