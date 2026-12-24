<!--
  Every state `pricing-states.playwright.ts` captures and checks (COR-3566): the two pricing
  components with a form, each plan status, no plan, long names and both upgrade layouts with a link
  and with a form. Each state is a region named by `data-state`.
-->
<script lang="ts">
  import {
    Grid,
    PlanSummary,
    PricingCard,
    PricingComparison,
    UpgradePrompt,
  } from '@lostgradient/cinder';

  const statuses = ['active', 'ending', 'payment-problem', 'processing', 'ended'] as const;
  const formAction = { action: '/checkout', fields: { plan: 'pro' } };
  const plan = {
    name: 'Team',
    price: '$29 / month',
    date: '3 March 2027',
    features: ['Ten seats', 'Audit log', 'Email support'],
  };
  const long = 'Enterprise collaboration with unlimited everything, annually';
  const unbroken = 'Internationalisationandcomplianceplanforeveryone';
  const groups = [
    {
      id: 'core',
      label: 'Core',
      features: [
        { id: 'projects', label: 'Projects', values: { starter: '3', team: 'Unlimited' } },
        { id: 'audit', label: 'Audit log', values: { team: true } },
      ],
    },
  ];
  const tiers = (teamName: string, label: string) => [
    {
      id: 'starter',
      name: 'Starter',
      price: '$0',
      period: '/month',
      callToAction: { label: 'Start free', href: '#starter' },
    },
    {
      id: 'team',
      name: teamName,
      price: '$29',
      period: '/month',
      featured: true,
      callToAction: { label, formAction },
    },
  ];
  const labelled = (label: string) =>
    tiers('Team', label).map((tier) => ({
      ...tier,
      callToAction: { ...tier.callToAction, label },
    }));
  const offer = {
    title: 'Exports are a Pro feature',
    reason: 'Download every record as a spreadsheet, on a schedule or whenever you like.',
    planName: 'Pro',
    price: '$29 / month',
  };
</script>

<main class="states">
  <h1 class="cinder-sr-only">Pricing states</h1>

  <section data-state="card-form">
    <h2 class="cinder-sr-only">Card with a form</h2>
    <PricingCard
      name="Pro"
      price="$29 / month"
      features={['Unlimited projects', '50 GB storage']}
      callToActionLabel="Choose Pro"
      {formAction}
      featured
    />
  </section>

  <section data-state="comparison-form">
    <h2 class="cinder-sr-only">Comparison with a form</h2>
    <PricingComparison caption="Plans with a form" tiers={tiers('Team', 'Choose Team')} {groups} />
  </section>

  <!-- The spec presses these two, and answers the post so that the page stays. -->
  <section data-state="card-pending">
    <h2 class="cinder-sr-only">Card being sent</h2>
    <PricingCard
      name="Pro"
      price="$29 / month"
      features={['Unlimited projects', '50 GB storage']}
      callToActionLabel="Choose Pro"
      {formAction}
      featured
    />
  </section>

  <section data-state="comparison-pending">
    <h2 class="cinder-sr-only">Comparison with one plan being sent</h2>
    <PricingComparison
      caption="Plans while one is being sent"
      tiers={[
        ...tiers('Team', 'Choose Team'),
        {
          id: 'business',
          name: 'Business',
          price: '$99',
          period: '/month',
          callToAction: { label: 'Choose Business', formAction },
        },
      ]}
      {groups}
    />
  </section>

  <section data-state="summary-pending">
    <h2 class="cinder-sr-only">Plan being managed</h2>
    <PlanSummary plan={{ ...plan, status: 'active' }} manageAction={{ action: '/billing' }} />
  </section>

  <section data-state="prompt-pending">
    <h2 class="cinder-sr-only">Prompt being sent</h2>
    <UpgradePrompt {...offer} {formAction} />
  </section>

  <section data-state="comparison-pending-long">
    <h2 class="cinder-sr-only">Comparison with a long label being sent</h2>
    <PricingComparison
      caption="Plans while a long label is sent"
      tiers={tiers('Team', `Choose ${long}`)}
      {groups}
    />
  </section>

  <section data-state="summary-pending-long">
    <h2 class="cinder-sr-only">Plan with a long label being managed</h2>
    <PlanSummary
      plan={{ ...plan, status: 'active' }}
      manageAction={{ action: '/billing' }}
      manageLabel={`Manage ${long}`}
    />
  </section>

  <section data-state="prompt-pending-long">
    <h2 class="cinder-sr-only">Prompt with a long label being sent</h2>
    <UpgradePrompt {...offer} callToActionLabel={`Upgrade to ${long}`} {formAction} />
  </section>

  <section data-state="card-grid">
    <h2 class="cinder-sr-only">Three cards in a grid</h2>
    <Grid minItemWidth="16rem">
      <PricingCard
        name="Starter"
        price="Free"
        features={['Three projects', '1 GB storage']}
        callToActionLabel="Start free"
        href="#starter"
      />
      <PricingCard
        name="Pro"
        price="$29 / month"
        features={['Unlimited projects', '50 GB storage', 'Email support']}
        callToActionLabel="Choose Pro"
        {formAction}
        featured
      />
      <PricingCard
        name="Team"
        price="$99 / month"
        features={['Everything in Pro', 'Audit log']}
        callToActionLabel="Current plan"
        onPlanSelect={() => {}}
        selected
      />
    </Grid>
  </section>

  <section data-state="comparison-uneven">
    <h2 class="cinder-sr-only">Comparison with a wrapped name and a plan without an action</h2>
    <PricingComparison
      caption="Plans of uneven length"
      tiers={[...tiers(long, 'Choose Team'), { id: 'custom', name: 'Custom', price: 'Contact us' }]}
      {groups}
    />
  </section>

  <section data-state="comparison-uneven-text">
    <h2 class="cinder-sr-only">Comparison with uneven descriptions and labels</h2>
    <PricingComparison
      caption="Plans with uneven text"
      tiers={[
        {
          id: 'starter',
          name: 'Starter',
          price: '$0',
          callToAction: { label: 'Start free', href: '#starter' },
        },
        {
          id: 'team',
          name: 'Team',
          price: '$29',
          period: '/month',
          featured: true,
          description: `${long}. ${long}. ${long}.`,
          callToAction: { label: `Choose ${long}`, formAction },
        },
        {
          id: 'custom',
          name: long,
          price: 'Contact us',
          description: 'Priced by the seat.',
          callToAction: { label: 'Talk to us', href: '#custom' },
        },
      ]}
      {groups}
    />
  </section>

  <section data-state="long-labels">
    <h2 class="cinder-sr-only">Unbroken button labels</h2>
    <PricingCard
      name="Pro"
      price="$29 / month"
      features={['Unlimited projects']}
      callToActionLabel={unbroken}
      {formAction}
    />
    <PricingCard
      name="Pro"
      price="$29 / month"
      features={['Unlimited projects']}
      callToActionLabel={unbroken}
      href="#pricing"
    />
    <PricingComparison caption="Plans with unbroken labels" tiers={labelled(unbroken)} {groups} />
    <PlanSummary
      plan={{ ...plan, status: 'active' }}
      manageAction={{ action: '/billing' }}
      manageLabel={unbroken}
    />
    <PlanSummary emptyCallToAction={{ label: unbroken, href: '#pricing' }} />
    <PlanSummary emptyCallToAction={{ label: unbroken, formAction }} />
    <UpgradePrompt {...offer} callToActionLabel={unbroken} href="#pricing" />
    <UpgradePrompt {...offer} callToActionLabel={unbroken} {formAction} />
    <UpgradePrompt {...offer} layout="row" callToActionLabel={unbroken} href="#pricing" />
    <UpgradePrompt {...offer} layout="row" callToActionLabel={unbroken} {formAction} />
  </section>

  {#each statuses as status (status)}
    <section data-state={`summary-${status}`}>
      <h2 class="cinder-sr-only">Plan {status}</h2>
      <PlanSummary plan={{ ...plan, status }} manageAction={{ action: '/billing' }} />
    </section>
  {/each}

  <section data-state="summary-none">
    <h2 class="cinder-sr-only">No plan</h2>
    <PlanSummary />
  </section>

  <section data-state="summary-none-link">
    <h2 class="cinder-sr-only">No plan with a link</h2>
    <PlanSummary emptyCallToAction={{ label: 'Choose a plan', href: '#pricing' }} />
  </section>

  <section data-state="summary-none-form">
    <h2 class="cinder-sr-only">No plan with a form</h2>
    <PlanSummary emptyCallToAction={{ label: 'Choose a plan', formAction }} />
  </section>

  <section data-state="long-names">
    <h2 class="cinder-sr-only">Long names</h2>
    <PricingCard
      name={long}
      price="$1,299,000 / month"
      features={[unbroken]}
      callToActionLabel={`Choose ${long}`}
      {formAction}
      selected
    />
    <PricingComparison
      caption="Plans with long names"
      tiers={tiers(long, `Choose ${long}`)}
      {groups}
    />
    <PlanSummary
      plan={{ ...plan, name: unbroken, status: 'payment-problem', features: [long, unbroken] }}
      manageAction={{ action: '/billing' }}
      manageLabel={`Manage ${long}`}
    />
    <UpgradePrompt
      {...offer}
      title={long}
      planName={unbroken}
      callToActionLabel={`Upgrade to ${long}`}
      {formAction}
    />
    <UpgradePrompt
      {...offer}
      layout="row"
      title={long}
      planName={unbroken}
      callToActionLabel={`Upgrade to ${long}`}
      {formAction}
    />
  </section>

  <section data-state="prompt-block-link">
    <h2 class="cinder-sr-only">Block prompt with a link</h2>
    <UpgradePrompt {...offer} href="#pricing" />
  </section>

  <section data-state="prompt-block-form">
    <h2 class="cinder-sr-only">Block prompt with a form</h2>
    <UpgradePrompt {...offer} {formAction} />
  </section>

  <section data-state="prompt-row-link">
    <h2 class="cinder-sr-only">Row prompt with a link</h2>
    <UpgradePrompt {...offer} layout="row" href="#pricing" />
  </section>

  <section data-state="prompt-row-form">
    <h2 class="cinder-sr-only">Row prompt with a form</h2>
    <UpgradePrompt {...offer} layout="row" {formAction} />
  </section>
</main>

<style>
  .states {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-8);
  }

  .states > section {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-4);
  }
</style>
