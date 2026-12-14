<script lang="ts">
  import { Alert, FormSection, GroupedList, GroupedListItem, Badge } from '@lostgradient/cinder';

  import { installCodex, type CodexSetup } from '~/src/lib/host-codex.ts';
  import { router } from '~/src/lib/router.svelte.ts';

  interface Props {
    setup: CodexSetup;
    updated: (setup: CodexSetup) => void;
  }

  let { setup, updated }: Props = $props();
  let installing = $state(false);
  let failed = $state(false);
  const installed = $derived(setup.installedVersion === setup.release);
  const program = $derived(
    installed ? 'Installed' : setup.installedVersion ? 'Wrong version' : 'Missing',
  );

  async function install(): Promise<void> {
    installing = true;
    failed = false;
    try {
      updated(await installCodex());
    } catch {
      failed = true;
    } finally {
      installing = false;
    }
  }
</script>

{#if setup.available}
  <FormSection grouped heading="Setup" />
  <GroupedList aria-label="Setup" data-codex-setup>
    <GroupedListItem
      actions={installed
        ? []
        : [
            {
              label: installing || setup.installing === true ? 'Installing…' : 'Install Codex',
              variant: 'primary' as const,
              disabled: installing || setup.installing === true,
              changes: true,
              onclick: () => void install(),
            },
          ]}
    >
      {#snippet title()}
        Codex program
        <Badge variant={installed ? 'success' : 'neutral'} size="sm">{program}</Badge>
      {/snippet}
      {#snippet subtitle()}
        {#if installed}
          Codex {setup.release}
        {:else if setup.installedVersion !== undefined}
          Codex {setup.installedVersion} is installed. Interborough needs {setup.release}.
        {:else}
          Codex {setup.release} isn’t installed on this computer.
        {/if}
      {/snippet}
    </GroupedListItem>
    <GroupedListItem
      actions={setup.billing === undefined
        ? [
            {
              label: 'Open model settings',
              href: router.href('/settings/models'),
            },
          ]
        : []}
    >
      {#snippet title()}
        Credential
        <Badge variant={setup.billing === undefined ? 'neutral' : 'success'} size="sm">
          {setup.billing === undefined ? 'Missing' : 'Set'}
        </Badge>
      {/snippet}
      {#snippet subtitle()}
        {#if setup.billing === 'plan-token'}
          {setup.email === undefined
            ? 'Runs on your ChatGPT plan.'
            : `Runs on your ChatGPT plan, ${setup.email}.`}
          {#if setup.hasApiKey}The saved API key is used only if you sign out.{/if}
        {:else if setup.billing === 'api-key'}
          Runs on your OpenAI API key.
        {:else if setup.planNeedsAttention && setup.hasApiKey}
          Check your ChatGPT sign-in, or sign out to use the saved OpenAI API key.
        {:else}
          Sign in with ChatGPT or save an OpenAI API key.
        {/if}
      {/snippet}
    </GroupedListItem>
  </GroupedList>
  {#if failed}<Alert variant="danger">Could not install Codex. Try again.</Alert>{/if}
{/if}

<style>
  @media (min-width: 640px) {
    :global([data-codex-setup] .cinder-grouped-list-item__content) {
      flex-wrap: nowrap;
    }
    :global([data-codex-setup] .cinder-grouped-list-item__actions) {
      flex: none;
    }
  }
</style>
