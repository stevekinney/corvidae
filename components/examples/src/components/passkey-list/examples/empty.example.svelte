<script lang="ts" module>
  export const title = 'No passkeys';
  export const description = 'The empty state holds the add button.';
</script>

<script lang="ts">
  import { PasskeyList } from '@lostgradient/cinder';
</script>

<PasskeyList passkeys={[]} waysIn={[]} removeAction="/auth/passkeys/remove" onAdd={() => {}} />
