<script lang="ts" module>
  export const title = 'Signed-in devices';
  export const description = 'The current session is marked; every other one can be ended.';
</script>

<script lang="ts">
  import { SessionList } from '@lostgradient/cinder';
</script>

<SessionList
  sessions={[
    {
      id: 'here',
      method: 'passkey',
      label: 'Firefox on Linux',
      place: 'Denver',
      lastActiveAt: '2026-03-02T17:00:00Z',
      current: true,
    },
    {
      id: 'phone',
      method: 'oauth',
      provider: 'https://github.com',
      providerLabel: 'GitHub',
      label: 'Safari on iPhone',
      place: 'Portland',
      lastActiveAt: '2026-02-27T09:30:00Z',
      current: false,
    },
  ]}
  endAction="/auth/sessions/end"
/>
