<script lang="ts" module>
  export const title = 'A fact that links';
  export const description =
    'Pass href to make a value a link; it keeps an underline, since it sits in a row of muted text. With no icons, labelsVisible draws each fact’s kind before its value. The fact still wraps as a whole.';
</script>

<script lang="ts">
  import { KeyFacts } from '@lostgradient/cinder';
</script>

<div style="max-width: 20rem;">
  <KeyFacts
    label="Details"
    labelsVisible
    items={[
      { label: 'Kind', value: 'Cocktail bar' },
      { label: 'Neighborhood', value: 'Lower Downtown', href: '/neighborhoods/lodo' },
      { label: 'Price', value: '$$' },
    ]}
  />
</div>
