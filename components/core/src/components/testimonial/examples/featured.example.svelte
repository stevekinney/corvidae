<script lang="ts" module>
  export const title = 'Featured, centred';
  export const description =
    'One large quote, centred, with the customer’s logo above it and a five-star rating.';
</script>

<script lang="ts">
  import { Testimonial } from '@lostgradient/cinder';
</script>

<Testimonial
  size="featured"
  align="center"
  rating={5}
  quote="We moved forty services onto it in a quarter and never once had to page the platform team. It just stays out of the way."
  author={{ name: 'Priya Raman', role: 'Head of Platform, Northwind' }}
>
  {#snippet logo()}
    <svg role="img" aria-label="Northwind" width="132" height="28" viewBox="0 0 132 28" fill="none">
      <circle cx="14" cy="14" r="11" stroke="currentColor" stroke-width="3" />
      <path d="M8 14h12M14 8v12" stroke="currentColor" stroke-width="3" />
      <text
        x="34"
        y="20"
        fill="currentColor"
        font-size="18"
        font-weight="700"
        font-family="sans-serif">Northwind</text
      >
    </svg>
  {/snippet}
</Testimonial>
