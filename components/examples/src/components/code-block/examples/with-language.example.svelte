<script lang="ts" module>
  export const title = 'With language label and copy';
  export const description =
    'Hide the language label while retaining syntax highlighting and the copy action.';
</script>

<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';

  const code = `SELECT id, name, created_at
FROM users
WHERE active = true
ORDER BY created_at DESC
LIMIT 10;`;
</script>

<CodeBlock {code} language="sql" languageLabelVisible={false} copyable />
