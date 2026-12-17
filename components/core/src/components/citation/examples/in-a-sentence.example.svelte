<script lang="ts" module>
  export const title = 'Markers in a sentence';
  export const description =
    'A marker sits at the end of the claim it supports, and adjacent markers each open their own source list.';
</script>

<script lang="ts">
  import { Citation } from '@lostgradient/cinder';
</script>

<p>
  Nightly digests now run at 6 a.m.<Citation
    sources={[{ label: 'Release notes', url: 'https://example.com/release-notes' }]}
  />
  and retry failed sends once<Citation
    sources={[
      { label: 'Delivery policy', url: '/docs/delivery' },
      { label: 'Internal runbook', detail: 'Retries are capped at one.' },
    ]}
  /><Citation
    sources={[{ label: 'Incident review', url: 'https://example.com/incident' }]}
  />.
</p>
