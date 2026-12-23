<script lang="ts">
  import WorkflowList from '~/src/routes/workflows/list/workflow-list.svelte';
  import HealthFrame from './health-frame.svelte';
</script>

<!-- The list says itself whether it is live, so the frame's own Live would contradict it. -->
<HealthFrame active="runs" live={false}>
  <WorkflowList headingLevel={2} showConnectionIndicator={false} />
</HealthFrame>
