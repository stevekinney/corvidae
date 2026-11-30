<script lang="ts" module>
  export const title = 'One-line summary';
  export const description =
    "A few short pairs read as one line that wraps at the card's width and never cuts a value.";
</script>

<script lang="ts">
  import { PayloadInspector } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 11rem;">
  <PayloadInspector
    value={{ url: 's3://media-uploads/resized/42.webp', width: 640, height: 480 }}
    label="Result"
  />
</div>
