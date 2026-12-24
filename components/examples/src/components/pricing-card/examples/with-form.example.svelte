<script lang="ts" module>
  export const title = 'Starting a checkout';
  export const description =
    'Pass formAction and the CTA is a button in a form that posts, with or without JavaScript.';
</script>

<script lang="ts">
  import { PricingCard } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 22rem;">
  <PricingCard
    name="Pro"
    price="$29/month"
    features={['Unlimited projects', '50 GB storage', 'Priority support']}
    callToActionLabel="Choose Pro"
    formAction={{ action: '/checkout', fields: { plan: 'pro' } }}
  />
</div>
