<script lang="ts">
  /**
   * The Providers part of Settings › Models (board SettingsShell, "Models, /settings/models" and
   * "Models, provider connected"): each provider that has a plugin, in the order Anthropic, OpenAI,
   * Gemini, with what its models are called under its name. A provider that needs a key it lacks
   * shows only Connect; a connected one shows a Connected dot and Manage, which opens the dialog
   * that replaces or removes its key and edits its plugin's settings. A provider that declares no
   * secret (a local Ollama) is connected with no key: its Manage holds only its settings, and with
   * none it shows the Connected dot alone. There is no banner and no "Not connected" badge: while
   * none is connected, the description says why agents cannot answer. A host that keeps its
   * configuration in its deployment cannot save a key, and says so.
   */
  import {
    Alert,
    FormSection,
    GroupedList,
    GroupedListItem,
    StatusDot,
  } from '@lostgradient/cinder';

  import { MODELS_COPY } from '~/src/application/copy/models.ts';
  import type { ProvidersSnapshot } from '~/src/lib/host-providers.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import ChatgptProviderRow from './chatgpt-provider-row.svelte';
  import ConnectDialog from './connect-dialog.svelte';
  import ManageDialog from './manage-dialog.svelte';
  import RemoveKeyDialog from './remove-key-dialog.svelte';
  import ReplaceKeyDialog from './replace-key-dialog.svelte';
  import { providerTagline, providersInOrder } from './format-model.ts';
  import {
    hasSettingsToShow,
    providerTitle,
    type ProviderConfigurationSource,
  } from './provider-configuration.ts';

  interface Props {
    snapshot: ProvidersSnapshot;
    /** The provider whose dialog is open, or `null`. The page binds it so the empty Models list can open one too. */
    connecting: string | null;
    /** The configuration of each provider's plugin, by provider name, which Connect and Manage draw and save. */
    configurations?: ReadonlyMap<string, ProviderConfigurationSource>;
  }

  let { snapshot, connecting = $bindable(), configurations = new Map() }: Props = $props();

  const copy = MODELS_COPY.providers;

  /** The provider whose Manage dialog is open. */
  let managing = $state<string | null>(null);
  /** The provider whose Replace key dialog is open. */
  let replacing = $state<string | null>(null);
  /** The provider whose Remove key confirmation is open. */
  let removing = $state<string | null>(null);

  const locked = $derived(snapshot.lockReason !== undefined);
  const entries = $derived(
    providersInOrder(snapshot.providers.filter((entry) => entry.name !== 'chatgpt')),
  );
  const anyConnected = $derived(snapshot.providers.some((entry) => entry.connected));
  /** Whether the provider being managed holds a key the dialog can replace or remove: a keyless one has none. */
  const managedHasKey = $derived(
    snapshot.providers.some((entry) => entry.name === managing && entry.hasKey),
  );
  const managedModelCount = $derived(
    snapshot.models.filter((entry) => entry.provider === managing && !entry.off).length,
  );
</script>

<div class="ib-providers" data-section="providers">
  <!-- The heading stands alone and the list draws its own surface: a list inside a grouped section
       was padded twice, so its rows sat 32px in while a sibling card's sat 16px. -->
  <FormSection
    grouped
    heading={copy.heading}
    description={anyConnected
      ? copy.connectedDescription
      : snapshot.models.length > 0
        ? copy.listedDescription
        : copy.description}
  />
  <div class="ib-providers__group">
    {#if locked}
      <Alert variant="info" data-testid="providers-locked">
        <p class="ib-providers__alert">{MODELS_COPY.locked}</p>
      </Alert>
    {/if}
    <GroupedList aria-label={copy.heading}>
      {#each entries as provider (provider.name)}
        {@const name = providerTitle(provider.name, configurations)}
        {@const tagline = providerTagline(provider.name)}
        {#snippet subtitle()}
          {#snippet connected()}
            <StatusDot status="success" label={copy.connected} labelVisible />
          {/snippet}
          <RowFacts
            first={provider.connected ? connected : undefined}
            facts={tagline === undefined ? [] : [tagline]}
          />
        {/snippet}
        <!-- The text action goes in `actions`, not the fixed icon column of `action`, which clipped
             "Connect" and "Manage" to their first letter (COR-2917). A keyless provider has no key
             to manage: Manage is there only for its settings. -->
        {@const rowActions = provider.connected
          ? provider.hasKey || hasSettingsToShow(configurations.get(provider.name))
            ? [
                {
                  label: copy.manage,
                  accessibleName: copy.manageLabel(name),
                  onclick: () => (managing = provider.name),
                },
              ]
            : []
          : [
              {
                label: copy.connect,
                accessibleName: copy.connectLabel(name),
                onclick: () => (connecting = provider.name),
              },
            ]}
        {#if provider.name === 'openai'}
          <ChatgptProviderRow
            hasKey={provider.hasKey}
            {locked}
            openKey={() => {
              if (provider.hasKey) managing = provider.name;
              else connecting = provider.name;
            }}
          />
        {:else}
          <GroupedListItem
            data-provider={provider.name}
            {...provider.connected || tagline !== undefined ? { subtitle } : {}}
            actions={rowActions.map((item) => ({
              ...item,
              disabled: locked,
              ...(locked ? { disabledReason: MODELS_COPY.locked } : {}),
            }))}
          >
            {#snippet title()}{name}{/snippet}
          </GroupedListItem>
        {/if}
      {/each}
    </GroupedList>
  </div>
</div>

<ConnectDialog bind:provider={connecting} {configurations} />
<ManageDialog
  bind:provider={managing}
  {configurations}
  hasKey={managedHasKey}
  modelCount={managedModelCount}
  onReplace={(provider: string) => (replacing = provider)}
  onRemove={(provider: string) => (removing = provider)}
/>
<ReplaceKeyDialog bind:provider={replacing} />
<RemoveKeyDialog bind:provider={removing} />

<style>
  .ib-providers {
    min-inline-size: 0;
  }

  .ib-providers__group {
    display: grid;
    gap: var(--cinder-space-3);
    margin-block-start: var(--cinder-space-2);
    min-inline-size: 0;
  }

  /* A row's text action ends at the card's normal inline padding, the 16px its text starts at; a
     row's own end padding is half that, which set Connect 8px from the edge. */
  .ib-providers__group :global([data-provider] > div:last-child) {
    padding-inline-end: var(--cinder-space-4);
  }

  .ib-providers__alert {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
