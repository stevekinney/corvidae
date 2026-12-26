<script lang="ts" module>
  export const title = 'Two passkeys';
  export const description = 'Each removal names the ways in that would remain.';
</script>

<script lang="ts">
  import { PasskeyList } from '@lostgradient/cinder';

  const passkeys = [
    {
      id: 'laptop',
      name: 'Work laptop',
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
      lastUsedAt: '2026-01-20T17:00:00Z',
    },
  ];
</script>

<PasskeyList
  {passkeys}
  waysIn={[
    { kind: 'passkey', id: 'laptop', label: 'Work laptop' },
    { kind: 'passkey', id: 'key', label: 'Security key' },
    { kind: 'email', id: 'address', label: 'ada@example.com' },
  ]}
  removeAction="/auth/passkeys/remove"
  onAdd={() => {}}
/>
