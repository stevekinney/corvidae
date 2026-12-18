<script lang="ts" module>
  export const title = 'Two side by side';
  export const description =
    'Two testimonials in a two-column grid; each quote answers to its own width, and the pair stacks on a narrow screen.';
</script>

<script lang="ts">
  import { Grid, Testimonial } from '@lostgradient/cinder';
</script>

<Grid columns="repeat(auto-fit, minmax(min(18rem, 100%), 1fr))" gap="var(--cinder-space-10)">
  <Testimonial
    quote="Onboarding a new engineer used to take a week of tickets. Now it takes an afternoon."
    author={{ name: 'Marcus Webb', role: 'Engineering Manager, Lumen' }}
  />
  <Testimonial
    quote="The audit trail alone paid for it. Our security review went from a month to three days."
    author={{ name: 'Sofia Alvarez', role: 'CISO, Meridian Health' }}
  />
</Grid>
