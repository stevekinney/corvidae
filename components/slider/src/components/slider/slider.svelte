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
  import { isEdited, serverField } from '@lostgradient/foundation/_internal/server-field.ts';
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

  // Thumbs moved in the server's HTML, before this hydrated, stay where they were put. A range
  // moved past itself is read back in order.
  const sliderId = $props.id();
  const served = [
    ...(serverField(sliderId)?.querySelectorAll<HTMLInputElement>('input[type="range"]') ?? []),
  ];
  if (served.some(isEdited)) {
    untrack(() => {
      const [low = min, high = max] = served.map((input) => Number(input.value));
      value = normalizeValueForMode(mode === 'range' ? [low, high] : low, mode, min, max);
    });
  }

  const isRange = $derived(mode === 'range');

  // A range thumb's bound is the other thumb, which only script can keep true, so the server does
  // not write it: without script each thumb announces the native `min` and `max`.
  let hasMounted = $state(false);
  $effect(() => {
    hasMounted = true;
  });

  const lowValue = $derived(Array.isArray(currentValue) ? currentValue[0] : currentValue);
  const highValue = $derived(Array.isArray(currentValue) ? currentValue[1] : currentValue);

  const thumbs = $derived<('single' | 'low' | 'high')[]>(isRange ? ['low', 'high'] : ['single']);

  function valueOf(thumb: 'single' | 'low' | 'high'): number {
    return thumb === 'high' ? highValue : lowValue;
  }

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

  function focusThumb(thumb: 'single' | 'low' | 'high') {
    const input = trackElement?.querySelector<HTMLElement>(`[data-cinder-slider-thumb="${thumb}"]`);
    if (input && document.activeElement !== input) input.focus();
  }

  /**
   * The browser moved a thumb itself: assistive technology stepping it, mostly. `step="any"` lets
   * it move by a fraction of the span, so a move that would snap straight back takes one step.
   */
  function handleNativeInput(
    event: Event & { currentTarget: HTMLInputElement },
    thumb: 'single' | 'low' | 'high',
  ) {
    const input = event.currentTarget;
    const current = () => (thumb === 'high' ? highValue : lowValue);
    const raw = Number(input.value);
    // A pointer drag is followed here, not by the browser.
    if (!disabled && gesture?.pointer === undefined && raw !== current()) {
      let next = raw;
      if (snap(raw, min, max, safeStep, snapList) === current()) {
        const key = raw > current() ? 'ArrowUp' : 'ArrowDown';
        const increment = safeStep || (max - min) / 100;
        next =
          keyboardValue(current(), key, min, max, increment, safePageStep, snapList, false) ?? raw;
      }
      const alone = !gesture;
      if (alone) beginGesture({ key: 'input' });
      if (thumb === 'single') updateSingle(next);
      else updateRange(thumb, next);
      if (alone) finishGesture();
    }
    input.value = String(current());
  }

  /**
   * Keeps a thumb's DOM value, and what a form reset returns it to, on the component's value. It
   * runs after the bounds are set, which a range input clamps against.
   */
  function holdValue(thumb: 'single' | 'low' | 'high') {
    return (input: HTMLInputElement) => {
      input.min = String(min);
      input.max = String(max);
      const next = String(thumb === 'high' ? highValue : lowValue);
      input.defaultValue = next;
      input.value = next;
    };
  }

  function handleThumbPointerDown(event: PointerEvent, thumb: 'single' | 'low' | 'high') {
    if (disabled || gesture || event.button !== 0) return;
    beginGesture({ pointer: event.pointerId });
    event.preventDefault();
    focusThumb(thumb);
    activeThumb = thumb;
    pointerPosition = { clientX: event.clientX, raw: thumb === 'high' ? highValue : lowValue };
    if (thumb === 'low' || thumb === 'high') activeThumbRecent = thumb;
  }

  function handleTrackPointerDown(event: PointerEvent) {
    if (disabled || gesture || event.button !== 0) return;
    // Ignore clicks that originated on a thumb — those are handled above.
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.dataset['cinderSliderThumb'] !== undefined) return;
    if (target?.dataset['cinderSliderHalo'] !== undefined) return;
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
    focusThumb(activated);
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
  data-cinder-adopt={sliderId}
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

    <!-- Every hit area comes before every thumb, so no area lies over the other thumb. -->
    {#each thumbs as thumb (thumb)}
      <span
        class="cinder-slider__halo"
        data-cinder-slider-halo={thumb}
        aria-hidden="true"
        style:--_cinder-slider-pos={fractionOf(valueOf(thumb), min, max)}
        onpointerdown={(event) => handleThumbPointerDown(event, thumb)}
      ></span>
    {/each}
    <!-- `step="any"`: a native step cannot reach a `max` that is off the step, so the script
         snaps, and an unhydrated value may be unsnapped. -->
    {#each thumbs as thumb (thumb)}
      <input
        type="range"
        class="cinder-slider__thumb"
        data-cinder-slider-thumb={thumb}
        data-cinder-active={(thumb !== 'single' && activeThumbRecent === thumb) || undefined}
        name={name && thumb !== 'single' ? `${name}.${thumb === 'low' ? 'min' : 'max'}` : name}
        {min}
        {max}
        step="any"
        value={valueOf(thumb)}
        defaultValue={valueOf(thumb)}
        {@attach holdValue(thumb)}
        {disabled}
        aria-label={ariaLabelFor(thumb)}
        aria-labelledby={labelledByFor(thumb)}
        aria-describedby={describedBy}
        aria-invalid={ariaInvalidFromField}
        aria-valuemin={hasMounted && isRange ? (thumb === 'high' ? lowValue : min) : undefined}
        aria-valuemax={hasMounted && isRange ? (thumb === 'low' ? highValue : max) : undefined}
        aria-valuetext={valueText || unit ? formattedAriaValue(valueOf(thumb)) : undefined}
        style:--_cinder-slider-pos={fractionOf(valueOf(thumb), min, max)}
        oninput={(event) => handleNativeInput(event, thumb)}
        onkeydown={(event) => handleKey(event, thumb)}
        onpointerdown={(event) => handleThumbPointerDown(event, thumb)}
      />
    {/each}
  </div>
</div>
