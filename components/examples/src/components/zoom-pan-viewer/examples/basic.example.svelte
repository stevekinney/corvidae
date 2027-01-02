<script lang="ts" module>
  export const title = 'Basic zoom and pan viewer';
  export const description =
    'Inspect a large surface with pointer zoom and pan controls. The viewer draws its own edge, so its bounds read on any page.';
</script>

<script lang="ts">
  import { ZoomPanViewer } from '@lostgradient/cinder';
</script>

<ZoomPanViewer ariaLabel="Architecture diagram" fit style="min-block-size: 20rem;">
  {#snippet children()}
    <svg
      width="640"
      height="220"
      viewBox="0 0 640 220"
      role="img"
      aria-label="Browser calls the API, which reads the database"
      style="display: block; color: var(--cinder-text-default);"
    >
      <g fill="none" stroke="currentColor" stroke-width="2">
        <rect x="24" y="70" width="160" height="80" rx="8" />
        <rect x="240" y="70" width="160" height="80" rx="8" />
        <rect x="456" y="70" width="160" height="80" rx="8" />
        <path d="M184 110h56M400 110h56" />
      </g>
      <g fill="currentColor" font-size="16" text-anchor="middle">
        <text x="104" y="115">Browser</text>
        <text x="320" y="115">API</text>
        <text x="536" y="115">Database</text>
      </g>
    </svg>
  {/snippet}
</ZoomPanViewer>
