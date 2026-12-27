<script lang="ts">
  import { Container } from '@lostgradient/cinder';
  import { WorkerList, type WorkerPresentation } from '@lostgradient/execution-controls/workers';

  // COR-3649: paired Workers that can have their access removed, one host's words in place of each
  // dot tone, and a long name whose status takes two lines on a phone. Every Worker is made up.
  const lastSeenAt = Date.UTC(2026, 0, 12, 9, 41);
  const remove = { id: 'remove', label: 'Remove access', destructive: true, icon: removeIcon };

  const tones = [
    ['success', 'Paired'],
    ['pending', 'Finishing setup'],
    ['danger', 'Setup didn’t finish'],
    ['warning', 'Waiting for you'],
    ['neutral', 'Set aside'],
    ['info', 'Updating'],
    ['accent', 'New'],
    ['online', 'On'],
    ['offline', 'Off'],
  ] as const;

  const workers: readonly WorkerPresentation[] = [
    {
      id: 'wrk-7f3a',
      name: 'Studio desktop',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [{ id: 'drain', label: 'Drain' }, remove],
    },
    {
      id: 'wrk-long',
      name: 'Reading-room computer under the window on the second floor of the annex',
      status: 'offline',
      standing: {
        label: 'Setup didn’t finish, so it has never connected to take any work',
        tone: 'danger',
      },
      location: { kind: 'own-server' },
      actions: [remove],
    },
    ...tones.map(([tone, label]) => ({
      id: `wrk-${tone}`,
      name: 'Laptop',
      status: 'offline' as const,
      standing: { label, tone },
      location: { kind: 'this-computer' as const },
      actions: [remove],
    })),
  ];
</script>

{#snippet removeIcon()}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 11h-6" />
  </svg>
{/snippet}

<Container maxWidth="narrow" padded={false}>
  <WorkerList label="Workers" {workers} onAction={() => {}} />
</Container>
