<script lang="ts">
  import { PasskeyList } from '@lostgradient/cinder';

  const passkeys = [
    {
      id: 'laptop',
      name: 'Work laptop for the analytical engine team',
      synced: true,
      authenticatorId: 'authenticator',
      createdAt: '2026-01-05T17:00:00Z',
      lastUsedAt: '2026-03-02T17:00:00Z',
    },
    {
      id: 'key',
      name: 'Security key',
      synced: false,
      authenticatorId: 'authenticator',
      createdAt: '2025-11-18T17:00:00Z',
      lastUsedAt: null,
    },
  ];
</script>

<PasskeyList
  {passkeys}
  waysIn={[
    { kind: 'passkey', id: 'laptop', label: passkeys[0]!.name },
    { kind: 'passkey', id: 'key', label: passkeys[1]!.name },
    { kind: 'email', id: 'address', label: 'ada@example.com' },
  ]}
  removeAction="/auth/passkeys/remove"
  onAdd={() => {}}
/>
