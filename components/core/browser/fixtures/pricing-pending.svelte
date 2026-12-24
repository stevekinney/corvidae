<!--
  One frame that shows what a pending pricing form and a wrapped or loading button look like
  (COR-3566), for the component sweep. It loads the aggregate stylesheet and the two new packages'
  own stylesheets. The two forms are submitted on mount, so their pending state is the real
  submission guard's. Their method is set to `dialog` first: the browser fires the submit event,
  which the guard sees uncancelled, and then sends nothing.
-->
<script lang="ts">
  import '../../src/styles/components.css';
  // By path, because the lint and type rules accept a side-effect import only of a `.css` file.
  import '../../../plan-summary/src/styles/index.css';
  import '../../../upgrade-prompt/src/styles/index.css';

  import { Button, PlanSummary, UpgradePrompt } from '@lostgradient/cinder';
  import { onMount } from 'svelte';

  const wrapped = 'Upgrade to the annual plan for the whole team';

  let root: HTMLElement;
  // A button pins its resting width when it starts loading, so it is drawn at rest first.
  let saving = $state(false);

  onMount(() => {
    saving = true;
    for (const form of root.querySelectorAll<HTMLFormElement>('[data-pending] form')) {
      // A `dialog` form outside a dialog fires its submit event and then sends nothing.
      form.method = 'dialog';
      form.requestSubmit();
    }
  });
</script>

<main class="pricing-pending" bind:this={root}>
  <h1 class="cinder-sr-only">Pending pricing forms</h1>

  <div class="pricing-pending__pair">
    <Button href="#upgrade" variant="secondary" label={wrapped} />
    <form method="post" action="#upgrade">
      <Button type="submit" variant="secondary" label={wrapped} />
    </form>
  </div>

  <div class="pricing-pending__narrow">
    <Button label="Save every change made to this workspace" loading={saving} />
  </div>

  <div><Button variant="secondary" loading={saving}>Save all changes</Button></div>

  <div class="pricing-pending__cards" data-pending>
    <PlanSummary
      plan={{ name: 'Team', price: '$29/month', status: 'active', features: ['Ten seats'] }}
      manageAction={{ action: '/pricing-pending/manage' }}
    />
    <UpgradePrompt
      title="Exports are a Pro feature"
      reason="Download every record."
      planName="Pro"
      price="$29 / month"
      formAction={{ action: '/pricing-pending/upgrade' }}
    />
  </div>
</main>

<style>
  .pricing-pending {
    display: grid;
    gap: var(--cinder-space-3);
  }

  .pricing-pending__pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--cinder-space-3);
    max-inline-size: calc(var(--cinder-space-4) * 22);
  }

  .pricing-pending__narrow {
    max-inline-size: calc(var(--cinder-space-4) * 12);
  }

  .pricing-pending__cards {
    display: grid;
    grid-template-columns: repeat(
      auto-fit,
      minmax(min(100%, calc(var(--cinder-space-4) * 18)), 1fr)
    );
    align-items: start;
    gap: var(--cinder-space-3);
  }
</style>
