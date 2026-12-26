<script lang="ts" module>
  export const title = 'No sessions';
  export const description = 'The empty state.';
</script>

<script lang="ts">
  import { SessionList } from '@lostgradient/cinder';
</script>

<SessionList sessions={[]} endAction="/auth/sessions/end" />
