<script lang="ts" module>
  export const title = 'Notifications permission gate (banner)';
  export const description = 'A banner-style capability gate for browser notifications.';
</script>

<script lang="ts">
  import { Button, CapabilityGate, Link } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <CapabilityGate feature="Notifications" state="permission-denied" variant="banner">
    {#snippet actions({ dismiss })}
      <Link href="#">Enable in settings</Link>
      <Button size="sm" variant="secondary" label="Dismiss" onclick={dismiss} />
    {/snippet}
  </CapabilityGate>
  <CapabilityGate feature="Location" state="permission-limited" variant="banner">
    Approximate location is available. Grant precise access in system settings if needed.
  </CapabilityGate>
  <CapabilityGate feature="Offline storage" state="unsupported" variant="callout">
    Your browser does not support offline storage. Some features may be limited.
  </CapabilityGate>
</div>
