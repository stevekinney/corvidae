<script lang="ts">
  import { Collapsible, FocusTrap } from '@lostgradient/cinder';
</script>

<FocusTrap>
  <button type="button" data-testid="first">First</button>
  <Collapsible trigger="Details">
    <a href="#hidden">Inside the closed panel</a>
  </Collapsible>
</FocusTrap>
