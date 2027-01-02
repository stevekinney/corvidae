<script lang="ts" module>
  export type {
    PlanStatus,
    PlanSummaryCallToAction,
    PlanSummaryPlan,
    PlanSummaryProps,
  } from './plan-summary.types.ts';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import CreditCard from '@lucide/svelte/icons/credit-card';

  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Card from '@lostgradient/card/components/card/card.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { FormAction } from '@lostgradient/foundation/utilities/form-action.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import { splitPrice } from '@lostgradient/foundation/utilities/split-price.ts';

  import type { PlanStatus, PlanSummaryProps } from './plan-summary.types.ts';
  import './plan-summary.css';

  const STATUS_VARIANTS = {
    active: 'success',
    ending: 'warning',
    'payment-problem': 'danger',
    processing: 'info',
    ended: 'neutral',
  } as const;

  const STATUS_LABELS: Record<PlanStatus, string> = {
    active: 'Active',
    ending: 'Ending',
    'payment-problem': 'Payment problem',
    processing: 'Processing',
    ended: 'Ended',
  };

  function describeStatus(status: PlanStatus, date: string | undefined): string {
    switch (status) {
      case 'active':
        return date ? `Renews on ${date}.` : 'Your plan is current.';
      case 'ending':
        return date ? `Ends on ${date}.` : 'Your plan will not renew.';
      case 'payment-problem':
        return date
          ? `Your last payment did not go through. Update your payment method to keep your plan. Renews on ${date}.`
          : 'Your last payment did not go through. Update your payment method to keep your plan.';
      case 'processing':
        return 'We are confirming your payment.';
      case 'ended':
        return date ? `Ended on ${date}.` : 'Your plan has ended.';
    }
  }

  let {
    plan,
    manageAction,
    manageLabel = 'Manage plan',
    headingLevel = 3,
    statusLabels = {},
    statusDescription = describeStatus,
    featuresLabel = 'Included',
    emptyTitle = 'No plan',
    emptyDescription = 'Your plan, its price and its renewal date will show here.',
    emptyCallToAction,
    loadingStatus = 'Submitting…',
    class: customClassName,
    ...rest
  }: PlanSummaryProps = $props();

  const uid = $props.id();
  const submission = createFormSubmission();
  const level = $derived(
    Number.isFinite(Math.trunc(Number(headingLevel)))
      ? Math.min(6, Math.max(1, Math.trunc(Number(headingLevel))))
      : 3,
  );

  // An ended plan includes nothing any more.
  const features = $derived(plan?.status === 'ended' ? [] : [...new Set(plan?.features ?? [])]);
  const price = $derived(splitPrice(plan?.price ?? ''));
</script>

{#snippet submitForm(
  formAction: FormAction,
  label: string,
  variant: 'primary' | 'secondary',
  key: string,
)}
  <form method="post" action={formAction.action} onsubmit={submission.onsubmit(key)}>
    {#each Object.entries(formAction.fields ?? {}) as [name, value] (name)}
      <input type="hidden" {name} {value} />
    {/each}
    <Button
      type="submit"
      {label}
      {variant}
      fullWidth
      loading={submission.isPending(key)}
      {loadingStatus}
    />
  </form>
{/snippet}

<svelte:window onpageshow={submission.onpageshow} />

{#snippet manageFooter()}
  {#if manageAction}
    {@render submitForm(
      manageAction,
      manageLabel,
      plan?.status === 'payment-problem' ? 'primary' : 'secondary',
      'manage',
    )}
  {/if}
{/snippet}

<div
  {...rest}
  class={classNames('cinder-plan-summary', customClassName)}
  data-cinder-status={plan?.status}
>
  {#if plan}
    <Card {...manageAction ? { footer: manageFooter } : {}}>
      {#snippet header()}
        <div class="cinder-plan-summary__heading">
          <svelte:element this={`h${level}`}>{plan.name}</svelte:element>
          <span role="status"
            ><Badge variant={STATUS_VARIANTS[plan.status]}
              >{statusLabels[plan.status] ?? STATUS_LABELS[plan.status]}</Badge
            ></span
          >
        </div>
      {/snippet}
      <div class="cinder-plan-summary__body">
        <p class="cinder-plan-summary__price">
          {price.amount}{#if price.unit}<span
              class="cinder-plan-summary__period"
              data-cinder-separate={/^\s/.test(price.unit) ? undefined : ''}>{price.unit}</span
            >{/if}
        </p>
        <div class="cinder-plan-summary__status" aria-live="polite">
          <span>{statusDescription(plan.status, plan.date)}</span>
        </div>
        {#if features.length > 0}
          <div class="cinder-plan-summary__included">
            <p id={`${uid}-features`} class="cinder-plan-summary__features-label">
              {featuresLabel}
            </p>
            <ul class="cinder-plan-summary__features" aria-labelledby={`${uid}-features`}>
              {#each features as feature (feature)}
                <li>
                  <span class="cinder-plan-summary__mark" aria-hidden="true"><Check /></span>
                  <span>{feature}</span>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </div>
    </Card>
  {:else}
    {#snippet emptyIcon()}
      <CreditCard />
    {/snippet}
    {#snippet emptyForm()}
      {#if emptyCallToAction?.formAction}
        {@render submitForm(
          emptyCallToAction.formAction,
          emptyCallToAction.label,
          'primary',
          'choose',
        )}
      {/if}
    {/snippet}
    <EmptyState
      title={emptyTitle}
      description={emptyDescription}
      {headingLevel}
      icon={emptyIcon}
      {...emptyCallToAction?.href === undefined
        ? {}
        : { actions: [{ label: emptyCallToAction.label, href: emptyCallToAction.href }] }}
      {...emptyCallToAction?.formAction ? { action: emptyForm } : {}}
    />
  {/if}
</div>
