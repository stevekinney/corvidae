<script lang="ts">
  import { default as JsonDiffViewer } from '@lostgradient/json-diff-viewer/components/json-diff-viewer/index.ts';

  const before = {
    name: 'Release pipeline',
    retries: 2,
    notify: { channel: 'email', owners: ['ada', 'grace'] },
    legacy: true,
  };
  const after = {
    name: 'Release pipeline',
    retries: 4,
    notify: { channel: 'chat', owners: ['ada', 'grace', 'linus'] },
    region: 'us-east',
  };
</script>

<JsonDiffViewer {before} {after} label="Pipeline configuration changes" />
