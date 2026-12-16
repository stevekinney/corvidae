<script lang="ts" module>
  export const title = 'Managed setting';
  export const description = 'Explain why a setting is controlled by policy.';
</script>

<script lang="ts">
  import { PolicyLock } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let policyId = $derived(`${mountIdPrefix ?? uid}-retention-policy`);
</script>

<PolicyLock
  id={policyId}
  label="Retention policy"
  reason="Managed by your organization"
  source="Security policy"
  reasonVisible
/>
