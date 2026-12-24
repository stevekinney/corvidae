<script lang="ts" module>
  export type {
    SliderMode,
    SliderProps,
    SliderRangeProps,
    SliderSingleProps,
    SliderValue,
  } from './slider.types.ts';
</script>

<script lang="ts">
  import {
    chooseNearestThumb,
    sliderTickMarks,
    sliderVisibleValue,
    finePointerValue,
    fractionOf,
    keyboardValue,
    normalizeValueForMode,
    pointerValue,
    snap,
  } from './slider-input.ts';
  import { listenToGesture, type SliderGesture } from './slider-gesture-events.ts';
  import type { SliderProps, SliderValue } from './slider.types.ts';
  import { onDestroy, untrack } from 'svelte';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    observeTextDirection,
    resolveTextDirection,
  } from '@lostgradient/foundation/_internal/text-direction.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './slider.css';

  let {
    mode = 'single',
    min = 0,
    max = 100,
    value = $bindable<SliderValue>(mode === 'range' ? [min, max] : min),
    step = 1,
    pageStep,
    fineStep,
    label,
    valueText,
    unit,
    ticks,
    snapToTicks = true,
    disabled: disabledProp = false,
    name,
    class: className,
    onValueChange,
    onValueCommit,
    onValueCancel,
    headerVisible = true,
    rangeVisible = true,
    displayValue,
  }: SliderProps = $props();

  const formField = getFormFieldContext();
  const localeContext = getLocaleContext();
  const disabled = $derived(disabledProp || (formField?.disabled ?? false));
  let rootElement = $state<HTMLDivElement | null>(null);
  let directionRevision = $state(0);
  const resolvedDirection = $derived.by(() => {
    void directionRevision;
    return rootElement
      ? resolveTextDirection(rootElement.parentElement, localeContext?.direction)
      : localeContext?.direction;
  });
  const rootDirection = $derived(localeContext?.direction ? resolvedDirection : null);
  const isRightToLeft = $derived(resolvedDirection === 'rtl');

  $effect(() => {
    return observeTextDirection(rootElement?.parentElement, () => {
      directionRevision += 1;
    });
  });

  // Keep invalid steps out of input math and tick generation.
  const safeStep = $derived(!Number.isFinite(step) || step < 0 ? 1 : step);

  const safePageStep = $derived.by(() => {
    if (pageStep === undefined) return (safeStep || (max - min) / 100) * 10;
    if (!Number.isFinite(pageStep) || pageStep <= 0) return (safeStep || (max - min) / 100) * 10;
    return pageStep;
  });

  $effect(() => {
    if (!Number.isFinite(step) || step < 0) {
      devWarn(
        `[cinder/Slider] step must be a nonnegative finite number — received ${step}. Falling back to 1.`,
      );
    }
    if (pageStep !== undefined && (!Number.isFinite(pageStep) || pageStep <= 0)) {
      devWarn(
        `[cinder/Slider] pageStep must be a positive finite number — received ${pageStep}. Falling back to ${(safeStep || (max - min) / 100) * 10}.`,
      );
    }
  });

  // Normalize a tick array (or boolean) once. The list is filtered to
  // `[min, max]` so the renderer and the input rules share the same set of
  // valid stops.
  const tickList = $derived.by<number[] | null>(() => {
    if (!ticks) return null;
    if (Array.isArray(ticks)) {
      const validTicks = ticks.filter((t) => Number.isFinite(t) && t >= min && t <= max);
      validTicks.sort((a, b) => a - b);
      return validTicks;
    }
    return null;
  });

  // The stops input is limited to. Pointer, touch and keys all read this one list; the marks
  // are drawn from `tickList` whether or not they snap.
  const snapList = $derived(snapToTicks ? tickList : null);

  const resetTarget = untrack(() =>
    normalizeValueForMode(value ?? (mode === 'range' ? [min, max] : min), mode, min, max),
  );

  const currentValue = $derived<SliderValue>(
    normalizeValueForMode(
      value !== undefined ? (Array.isArray(value) ? [value[0], value[1]] : value) : resetTarget,
      mode,
      min,
      max,
    ),
  );

  const isRange = $derived(mode === 'range');

  const lowValue = $derived(Array.isArray(currentValue) ? currentValue[0] : currentValue);
  const highValue = $derived(Array.isArray(currentValue) ? currentValue[1] : currentValue);

  let gesture = $state.raw<SliderGesture | undefined>();
  let pointerPosition: { clientX: number; raw: number } | undefined;

  function snapshot(next: SliderValue): SliderValue {
    return Array.isArray(next) ? [next[0], next[1]] : next;
  }

  function beginGesture(owner: { pointer: number } | { key: string }) {
    const initial = snapshot(currentValue);
    gesture = { ...owner, initial, last: initial, changed: false };
  }

  function finishGesture(cancel = false) {
    const previous = gesture;
    gesture = undefined;
    activeThumb = null;
    pointerPosition = undefined;
    if (!previous?.changed) return;
    cancel ||= JSON.stringify(previous.initial) === JSON.stringify(previous.last);
    if (cancel) value = snapshot(previous.initial);
    const callback = cancel ? onValueCancel : onValueCommit;
    (callback as ((value: SliderValue) => void) | undefined)?.(
      snapshot(cancel ? previous.initial : previous.last),
    );
  }

  function handleGestureKeyUp(event: KeyboardEvent) {
    if (gesture?.key === event.key) finishGesture();
  }

  function handleGestureEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      finishGesture(true);
    }
  }

  function handleGestureBlur() {
    if (gesture) finishGesture(gesture.pointer !== undefined);
  }

  function handleFocusOut(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && rootElement?.contains(event.relatedTarget)) return;
    handleGestureBlur();
  }

  function handlePointerCancellation(event: PointerEvent) {
    if (gesture?.pointer === event.pointerId) finishGesture(true);
  }

  $effect(() => {
    if (!gesture) return;
    return listenToGesture({
      move: handleDocumentPointerMove,
      end: handleDocumentPointerEnd,
      cancel: handlePointerCancellation,
      keydown: handleGestureEscape,
      keyup: handleGestureKeyUp,
      blur: handleGestureBlur,
    });
  });

  onDestroy(() => finishGesture(true));

  function commit(next: SliderValue) {
    const normalized = normalizeValueForMode(next, mode, min, max);
    if (gesture) {
      if (JSON.stringify(gesture.last) === JSON.stringify(normalized)) return;
      gesture.changed = true;
      gesture.last = snapshot(normalized);
    }
    value = snapshot(normalized);
    (onValueChange as ((value: SliderValue) => void) | undefined)?.(normalized);
  }

  $effect(() => {
    const form = rootElement?.closest('form');
    if (!form) return;

    const handleReset = (event: Event) => {
      queueMicrotask(() => {
        if (event.defaultPrevented) return;
        value = Array.isArray(resetTarget) ? [resetTarget[0], resetTarget[1]] : resetTarget;
      });
    };

    form.addEventListener('reset', handleReset);
    return () => form.removeEventListener('reset', handleReset);
  });

  function updateSingle(nextValue: number) {
    commit(snap(nextValue, min, max, safeStep, snapList));
  }

  function updateRange(thumb: 'low' | 'high', nextValue: number) {
    const snapped = snap(nextValue, min, max, safeStep, snapList);
    if (thumb === 'low') {
      commit([Math.min(snapped, highValue), highValue]);
    } else {
      commit([lowValue, Math.max(snapped, lowValue)]);
    }
  }

  function handleKey(event: KeyboardEvent, thumb: 'single' | 'low' | 'high') {
    if (disabled || gesture?.pointer !== undefined || (event.repeat && !gesture)) return;
    const current = thumb === 'high' ? highValue : lowValue;
    const next = keyboardValue(
      current,
      event.key,
      min,
      max,
      event.shiftKey && fineStep !== undefined && fineStep > 0 && Number.isFinite(fineStep)
        ? fineStep
        : safeStep || (max - min) / 100,
      safePageStep,
      snapList,
      isRightToLeft,
    );
    if (next === undefined) return;
    event.preventDefault();
    if (!gesture) beginGesture({ key: event.key });
    if (thumb === 'single') {
      updateSingle(next);
    } else {
      activeThumbRecent = thumb;
      updateRange(thumb, next);
    }
  }

  let trackElement: HTMLDivElement | undefined = $state();
  let activeThumb: 'single' | 'low' | 'high' | null = $state(null);
  let activeThumbRecent: 'low' | 'high' | null = $state(null);

  function valueFromClientX(clientX: number): number {
    return pointerValue(trackElement, clientX, min, max, isRightToLeft);
  }

  function handleDocumentPointerMove(event: PointerEvent) {
    if (!activeThumb || gesture?.pointer !== event.pointerId) return;
    if (disabled) return finishGesture(true);
    let raw = valueFromClientX(event.clientX);
    if (
      pointerPosition &&
      fineStep !== undefined &&
      Number.isFinite(fineStep) &&
      fineStep > 0 &&
      trackElement
    ) {
      raw = finePointerValue(trackElement, event, pointerPosition, min, max, isRightToLeft);
      pointerPosition = { clientX: event.clientX, raw };
    }
    if (activeThumb === 'single') {
      updateSingle(raw);
    } else {
      updateRange(activeThumb, raw);
    }
  }

  function handleDocumentPointerEnd(event: PointerEvent) {
    if (gesture?.pointer === event.pointerId) finishGesture();
  }

  function handleThumbPointerDown(event: PointerEvent, thumb: 'single' | 'low' | 'high') {
    if (disabled || gesture || event.button !== 0) return;
    beginGesture({ pointer: event.pointerId });
    event.preventDefault();
    const target = event.currentTarget;
    if (target instanceof HTMLElement && document.activeElement !== target) {
      target.focus();
    }
    activeThumb = thumb;
    pointerPosition = { clientX: event.clientX, raw: thumb === 'high' ? highValue : lowValue };
    if (thumb === 'low' || thumb === 'high') activeThumbRecent = thumb;
  }

  function handleTrackPointerDown(event: PointerEvent) {
    if (disabled || gesture || event.button !== 0) return;
    // Ignore clicks that originated on a thumb — those are handled above.
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.dataset['cinderSliderThumb'] !== undefined) return;
    beginGesture({ pointer: event.pointerId });
    event.preventDefault();
    const raw = valueFromClientX(event.clientX);
    let activated: 'single' | 'low' | 'high';
    if (isRange) {
      const which = chooseNearestThumb(raw, lowValue, highValue);
      updateRange(which, raw);
      activeThumb = which;
      activeThumbRecent = which;
      activated = which;
    } else {
      updateSingle(raw);
      activeThumb = 'single';
      activated = 'single';
    }
    pointerPosition = { clientX: event.clientX, raw: activated === 'high' ? highValue : lowValue };
    // Move focus to the activated thumb so the user can immediately refine
    // the value with the keyboard. Matches the focus behavior of clicking
    // directly on a thumb.
    if (trackElement) {
      const thumb = trackElement.querySelector<HTMLElement>(
        `[data-cinder-slider-thumb="${activated}"]`,
      );
      if (thumb && document.activeElement !== thumb) thumb.focus();
    }
  }

  function accessibleNameFor(thumb: 'single' | 'low' | 'high'): string {
    if (thumb === 'single') return label;
    return `${label} — ${qualifierFor(thumb)}`;
  }

  function qualifierFor(thumb: 'low' | 'high'): string {
    return thumb === 'low' ? 'minimum value' : 'maximum value';
  }

  // FormField wiring. When inside a FormField the field's label becomes the
  // primary accessible name. In range mode we still need to disambiguate
  // the thumbs, so each thumb references both the field label and a hidden
  // qualifier span via `aria-labelledby`.
  const formFieldLabelId = $derived(formField?.labelId);
  const describedBy = $derived(formField?.describedBy);
  const ariaInvalidFromField = $derived(formField?.invalid);

  const sliderId = $props.id();
  const lowQualifierId = `${sliderId}-low-label`;
  const highQualifierId = `${sliderId}-high-label`;

  function labelledByFor(thumb: 'single' | 'low' | 'high'): string | undefined {
    if (!formFieldLabelId) return undefined;
    if (thumb === 'low') return `${formFieldLabelId} ${lowQualifierId}`;
    if (thumb === 'high') return `${formFieldLabelId} ${highQualifierId}`;
    return formFieldLabelId;
  }

  function ariaLabelFor(thumb: 'single' | 'low' | 'high'): string | undefined {
    return formFieldLabelId ? undefined : accessibleNameFor(thumb);
  }

  function formattedAriaValue(nextValue: number): string {
    const formatted = valueText ? valueText(nextValue) : String(nextValue);
    return unit ? `${formatted} ${unit}` : formatted;
  }

  const visibleValueText = $derived(
    displayValue
      ? isRange
        ? (displayValue as (value: [number, number]) => string)([lowValue, highValue])
        : (displayValue as (value: number) => string)(lowValue)
      : sliderVisibleValue(currentValue, unit),
  );

  const tickMarks = $derived(sliderTickMarks(tickList, ticks, min, max, safeStep));
</script>

<div
  onfocusout={handleFocusOut}
  bind:this={rootElement}
  class={classNames('cinder-slider', isRange && 'cinder-slider--range', className)}
  data-cinder-disabled={disabled || undefined}
  data-cinder-in-field={formFieldLabelId ? '' : undefined}
  {...rootDirection ? { dir: rootDirection } : {}}
>
  <div class="cinder-slider__header">
    {#if headerVisible && !formFieldLabelId}<span class="cinder-slider__label">{label}</span>{/if}
    <span class="cinder-slider__value">{visibleValueText}</span>
  </div>
  {#if isRange}
    <span id={lowQualifierId} class="cinder-sr-only">
      {qualifierFor('low')}
    </span>
    <span id={highQualifierId} class="cinder-sr-only">
      {qualifierFor('high')}
    </span>
  {/if}

  <div
    bind:this={trackElement}
    class="cinder-slider__track"
    onpointerdown={handleTrackPointerDown}
    role="presentation"
  >
    {#if rangeVisible}
      <div
        class="cinder-slider__range"
        style:--_cinder-slider-low={fractionOf(lowValue, min, max)}
        style:--_cinder-slider-high={fractionOf(isRange ? highValue : lowValue, min, max)}
        aria-hidden="true"
      ></div>
    {/if}

    {#if tickMarks.length > 0}
      <div class="cinder-slider__ticks" aria-hidden="true">
        {#each tickMarks.filter((mark) => mark > min && mark < max) as tick (tick)}
          <span class="cinder-slider__tick" style:--_cinder-slider-tick={fractionOf(tick, min, max)}
          ></span>
        {/each}
      </div>
    {/if}

    {#if isRange}
      <div
        class="cinder-slider__thumb"
        data-cinder-slider-thumb="low"
        data-cinder-active={activeThumbRecent === 'low' || undefined}
        role="slider"
        tabindex={disabled ? -1 : 0}
        aria-label={ariaLabelFor('low')}
        aria-labelledby={labelledByFor('low')}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalidFromField}
        aria-valuemin={min}
        aria-valuemax={highValue}
        aria-valuenow={lowValue}
        aria-valuetext={valueText || unit ? formattedAriaValue(lowValue) : undefined}
        aria-disabled={disabled || undefined}
        aria-orientation="horizontal"
        style:--_cinder-slider-pos={fractionOf(lowValue, min, max)}
        onkeydown={(event) => handleKey(event, 'low')}
        onpointerdown={(event) => handleThumbPointerDown(event, 'low')}
      ></div>
      <div
        class="cinder-slider__thumb"
        data-cinder-slider-thumb="high"
        data-cinder-active={activeThumbRecent === 'high' || undefined}
        role="slider"
        tabindex={disabled ? -1 : 0}
        aria-label={ariaLabelFor('high')}
        aria-labelledby={labelledByFor('high')}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalidFromField}
        aria-valuemin={lowValue}
        aria-valuemax={max}
        aria-valuenow={highValue}
        aria-valuetext={valueText || unit ? formattedAriaValue(highValue) : undefined}
        aria-disabled={disabled || undefined}
        aria-orientation="horizontal"
        style:--_cinder-slider-pos={fractionOf(highValue, min, max)}
        onkeydown={(event) => handleKey(event, 'high')}
        onpointerdown={(event) => handleThumbPointerDown(event, 'high')}
      ></div>
    {:else}
      <div
        class="cinder-slider__thumb"
        data-cinder-slider-thumb="single"
        role="slider"
        tabindex={disabled ? -1 : 0}
        aria-label={ariaLabelFor('single')}
        aria-labelledby={labelledByFor('single')}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalidFromField}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={lowValue}
        aria-valuetext={valueText || unit ? formattedAriaValue(lowValue) : undefined}
        aria-disabled={disabled || undefined}
        aria-orientation="horizontal"
        style:--_cinder-slider-pos={fractionOf(lowValue, min, max)}
        onkeydown={(event) => handleKey(event, 'single')}
        onpointerdown={(event) => handleThumbPointerDown(event, 'single')}
      ></div>
    {/if}
  </div>

  {#if name}
    {#if isRange}
      <input type="hidden" name="{name}.min" value={lowValue} />
      <input type="hidden" name="{name}.max" value={highValue} />
    {:else}
      <input type="hidden" {name} value={lowValue} />
    {/if}
  {/if}
</div>
