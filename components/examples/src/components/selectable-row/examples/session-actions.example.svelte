<script lang="ts" module>
  export const title = 'Rows with their own actions';
  export const description =
    'Pressing a row selects it, while Pin and Open in a new tab stay buttons of their own with their own Tab stops. The row is at least 44px tall on touch. Pass meta unconditionally: an empty snippet takes no room.';
</script>

<script lang="ts">
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Pin from '@lucide/svelte/icons/pin';
  import { Button, SelectableRow, StatusDot } from '@lostgradient/cinder';

  const sessions = [
    {
      id: 'onboarding',
      title: 'Customer onboarding',
      description: 'Waiting for a signed contract before the workspace is created.',
      status: 'success',
      state: 'Running',
      updated: 'updated 2 minutes ago',
    },
    {
      id: 'invoices',
      title: 'Monthly invoices',
      description: 'Three of 214 invoices were returned by the mail server.',
      status: 'warning',
      state: 'Needs attention',
      updated: 'updated an hour ago',
    },
    {
      id: 'archive',
      title: 'Archive closed projects',
      description: 'Moved 38 projects to cold storage.',
      status: 'offline',
      state: 'Finished',
      updated: 'updated yesterday',
    },
  ] as const;

  let selected = $state<string>('onboarding');
  let pinned = $state<string[]>([]);

  function togglePin(id: string) {
    pinned = pinned.includes(id) ? pinned.filter((entry) => entry !== id) : [...pinned, id];
  }
</script>

<div style="display: grid; gap: var(--cinder-space-1); inline-size: 100%; max-inline-size: 48rem;">
  {#each sessions as session (session.id)}
    <SelectableRow
      selected={selected === session.id}
      onclick={() => {
        selected = session.id;
      }}
    >
      {#snippet leading()}<StatusDot
          status={session.status}
          label={session.state}
          labelVisible={false}
        />{/snippet}
      {#snippet title()}{session.title}{/snippet}
      {#snippet description()}{session.description}{/snippet}
      {#snippet meta()}{session.state}, {session.updated}{/snippet}
      {#snippet trailingActions()}
        <Button
          iconOnly
          variant="ghost"
          size="sm"
          aria-label={`Pin ${session.title}`}
          aria-pressed={pinned.includes(session.id)}
          title="Pin"
          onclick={() => togglePin(session.id)}
        >
          {#snippet leadingIcon()}<Pin
              size={16}
              fill={pinned.includes(session.id) ? 'currentColor' : 'none'}
              aria-hidden="true"
            />{/snippet}
        </Button>
        <Button
          iconOnly
          variant="ghost"
          size="sm"
          href={`https://example.com/sessions/${session.id}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${session.title} in a new tab`}
          title="Open in a new tab"
        >
          {#snippet leadingIcon()}<ExternalLink size={16} aria-hidden="true" />{/snippet}
        </Button>
      {/snippet}
    </SelectableRow>
  {/each}
</div>
