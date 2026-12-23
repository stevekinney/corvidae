<script lang="ts" module>
  export type { QuotaMeterProps, QuotaMeterState } from './quota-meter.types.ts';
</script>

<script lang="ts">
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { default as Meter } from '@lostgradient/meter/components/meter/index.ts';

  import type { QuotaMeterProps, QuotaMeterState } from './quota-meter.types.ts';
  import './quota-meter.css';

  let {
    used = 0,
    limit = 100,
    limitKind = 'hard',
    resetsAt,
    locale,
    timeZone = 'UTC',
    unlimited = false,
    label = 'Quota',
    labelVisible = true,
    children,
    class: customClassName,
    ...rest
  }: QuotaMeterProps = $props();
  const generatedId = $props.id();
  const labelId = `${generatedId}-label`;
  const figureId = `${generatedId}-figure`;
  const descriptionId = `${generatedId}-description`;
  const localeContext = getLocaleContext();
  let hasMounted = $state(false);
  $effect(() => {
    hasMounted = true;
  });
  const resolvedLocale = $derived(
    locale ?? localeContext?.locale ?? (hasMounted ? navigator.language : 'en-US'),
  );
  const numberFormat = $derived(new Intl.NumberFormat(resolvedLocale));
  const effectiveUsed = $derived(Number.isFinite(used) ? Math.max(0, used) : 0);
  const parsedResetDate = $derived(resetsAt === undefined ? undefined : new Date(resetsAt));
  const effectiveLimit = $derived(Number.isFinite(limit) && limit > 0 ? limit : 100);
  const isSoft = $derived(limitKind === 'soft');
  /** The last tenth of a limit is "near": the bar turns to the warning tone without being asked. */
  const NEAR_FRACTION = 0.9;
  const quotaState = $derived<QuotaMeterState>(
    unlimited
      ? 'unlimited'
      : effectiveUsed >= effectiveLimit
        ? 'over'
        : effectiveUsed >= effectiveLimit * NEAR_FRACTION
          ? 'near'
          : 'under',
  );
  const overBy = $derived(Math.max(0, effectiveUsed - effectiveLimit));
  const resetDate = $derived(
    parsedResetDate && !Number.isNaN(parsedResetDate.getTime())
      ? new Intl.DateTimeFormat(resolvedLocale, { dateStyle: 'medium', timeZone }).format(
          parsedResetDate,
        )
      : undefined,
  );
  const usedText = $derived(numberFormat.format(effectiveUsed));
  const limitText = $derived(`${isSoft ? 'about ' : ''}${numberFormat.format(effectiveLimit)}`);
  const figure = $derived(`${usedText} of ${limitText}`);
  const valueText = $derived(
    unlimited
      ? `${usedText} used, unlimited`
      : [
          `${usedText} of ${limitText} used`,
          quotaState === 'near' ? 'nearly full' : undefined,
          overBy > 0 ? `${numberFormat.format(overBy)} over` : undefined,
          resetDate ? `resets ${resetDate}` : undefined,
        ]
          .filter(Boolean)
          .join(', '),
  );
</script>

<div
  class={classNames('cinder-quota-meter', customClassName)}
  data-cinder-quota-state={quotaState}
  data-cinder-limit-kind={unlimited ? undefined : limitKind}
  {...rest}
>
  {#if unlimited}
    <!-- Nothing to measure against, so no track: the amount takes the figure's place at the
         inline end, and the row is a group named by its label and amount. It is not a live
         region, because the amount is rendered, not streamed. -->
    <div
      class="cinder-quota-meter__head"
      role="group"
      aria-label={labelVisible ? undefined : `${label}: ${valueText}`}
      aria-labelledby={labelVisible ? `${labelId} ${figureId}` : undefined}
      aria-describedby={children ? descriptionId : undefined}
    >
      {#if labelVisible}<span id={labelId} class="cinder-quota-meter__label">{label}</span>{/if}
      <span id={figureId} class="cinder-quota-meter__figure">{valueText}</span>
    </div>
  {:else}
    {#if labelVisible}
      <div class="cinder-quota-meter__head">
        <span id={labelId} class="cinder-quota-meter__label">{label}</span>
        <span class="cinder-quota-meter__figure" aria-hidden="true">{figure}</span>
      </div>
    {/if}
    <Meter
      value={Math.min(effectiveUsed, effectiveLimit)}
      max={effectiveLimit}
      {...labelVisible ? { ariaLabelledby: labelId } : { ariaLabel: label }}
      ariaValueText={valueText}
      aria-describedby={children ? descriptionId : undefined}
    />
  {/if}{#if children}<div id={descriptionId} class="cinder-quota-meter__description">
      {@render children()}
    </div>{/if}
</div>
