<script lang="ts" module>
  export const title = 'Secrets masked by key name';
  export const description =
    'With no schema to say which values are secret, a property whose name reads as one (token, key, password, authorization) is masked as a fallback. Pass redact to name the secret paths, or an empty list to hide nothing.';
</script>

<script lang="ts">
  import { PayloadInspector } from '@lostgradient/cinder';
  const request = {
    email: 'ada@example.com',
    password: 'correct-horse-battery',
    sessionToken: 'tok_8f3a91',
  };
</script>

<PayloadInspector value={request} label="Sign-in request" />
