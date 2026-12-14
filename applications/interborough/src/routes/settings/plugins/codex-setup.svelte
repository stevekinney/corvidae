<script lang="ts">
  import { Alert, Badge, Button, FormSection, GroupedList } from '@lostgradient/cinder';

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
  <GroupedList aria-label="Setup">
    <li class="setup-row">
      <div class="setup-text">
        <p class="setup-title">
          Codex program <Badge variant={installed ? 'success' : 'neutral'} size="sm"
            >{program}</Badge
          >
        </p>
        <p class="setup-note">
          {#if installed}
            Codex {setup.release}
          {:else if setup.installedVersion !== undefined}
            Codex {setup.installedVersion} is installed. Interborough needs {setup.release}.
          {:else}
            Codex {setup.release} isn’t installed on this computer.
          {/if}
        </p>
      </div>
      {#if !installed}
        <Button
          class="setup-action"
          variant="primary"
          size="sm"
          data-changes
          disabled={installing || setup.installing === true}
          onclick={() => void install()}
          >{installing || setup.installing === true ? 'Installing…' : 'Install Codex'}</Button
        >
      {/if}
    </li>
    <li class="setup-row">
      <div class="setup-text">
        <p class="setup-title">
          Credential
          <Badge variant={setup.billing === undefined ? 'neutral' : 'success'} size="sm">
            {setup.billing === undefined ? 'Missing' : 'Set'}
          </Badge>
        </p>
        <p class="setup-note">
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
        </p>
      </div>
      {#if setup.billing === undefined}
        <Button
          class="setup-action"
          variant="secondary"
          size="sm"
          href={router.href('/settings/models')}
        >
          Open model settings
        </Button>
      {/if}
    </li>
  </GroupedList>
  {#if failed}<Alert variant="danger">Could not install Codex. Try again.</Alert>{/if}
{/if}

<style>
  .setup-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-3);
    padding: var(--cinder-space-3) var(--cinder-space-4);
  }
  .setup-row + .setup-row {
    border-block-start: 1px solid var(--cinder-border);
  }
  .setup-text {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .setup-title {
    display: flex;
    align-items: baseline;
    gap: var(--cinder-space-2);
    margin: 0;
    font-weight: var(--cinder-font-medium);
  }
  .setup-note {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .setup-row :global(.setup-action) {
    flex: none;
  }
  @media (max-width: 639px) {
    .setup-row {
      align-items: start;
      flex-direction: column;
    }
    .setup-row :global(.setup-action) {
      min-block-size: var(--cinder-touch-target-min);
    }
  }
</style>
