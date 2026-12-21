<script lang="ts" module>
  export type { XyPadProps, XyPadAxis, XyPadValue } from './xy-pad.types.ts';
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    getFormFieldContext,
    setFormFieldContext,
  } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import Slider from '../slider/slider.svelte';
  import { listenToGesture } from '../slider/slider-gesture-events.ts';
  import { bounded, stepped, position } from '../slider/position-input.ts';
  import type { XyPadProps, XyPadValue, XyPadAxis } from './xy-pad.types.ts';
  let {
    label,
    x,
    y,
    value = $bindable(),
    disabled: disabledProp = false,
    class: className,
    onValueChange,
    onValueCommit,
    onValueCancel,
    onfocusout,
    ...rest
  }: XyPadProps = $props();
  const field = getFormFieldContext();
  const disabled = $derived(disabledProp || (field?.disabled ?? false));
  // The group owns the field name; child sliders retain their axis names.
  const groupId = $props.id();
  setFormFieldContext({
    controlId: groupId,
    labelId: undefined,
    get describedBy() {
      return field?.describedBy;
    },
    get descriptionId() {
      return field?.descriptionId;
    },
    get warningId() {
      return field?.warningId;
    },
    get managedId() {
      return field?.managedId;
    },
    get errorId() {
      return field?.errorId;
    },
    get invalid() {
      return field?.invalid;
    },
    get required() {
      return field?.required ?? false;
    },
    get disabled() {
      return disabled;
    },
  });
  const minimum = (axis: XyPadAxis) => axis.min ?? 0;
  const maximum = (axis: XyPadAxis) => axis.max ?? 100;
  const initialValue = untrack(() => ({ x: minimum(x), y: minimum(y) }));
  const current = $derived({
    x: bounded(value?.x ?? initialValue.x, minimum(x), maximum(x)),
    y: bounded(value?.y ?? initialValue.y, minimum(y), maximum(y)),
  });
  let surface = $state<HTMLDivElement>();
  let gesture = $state.raw<{
    pointer: number;
    initial: XyPadValue;
    last: XyPadValue;
    raw: XyPadValue;
    clientX: number;
    clientY: number;
    changed: boolean;
  }>();
  let axisInitial: XyPadValue | undefined;
  const same = (first: XyPadValue, second: XyPadValue) =>
    first.x === second.x && first.y === second.y;
  function finish(cancel = false) {
    const previous = gesture;
    gesture = undefined;
    if (!previous?.changed) return;
    cancel ||= same(previous.initial, previous.last);
    if (cancel) value = { ...previous.initial };
    (cancel ? onValueCancel : onValueCommit)?.({ ...(cancel ? previous.initial : previous.last) });
  }
  function update(next: XyPadValue) {
    if (!gesture || same(next, gesture.last)) return;
    gesture.changed = true;
    gesture.last = next;
    value = { ...next };
    onValueChange?.({ ...next });
  }
  function surfaceTravel() {
    if (!surface) return;
    const bounds = surface.getBoundingClientRect();
    const marker = surface.querySelector('.cinder-xy-pad__crosshair')?.getBoundingClientRect();
    if (!marker) return;
    const styles = getComputedStyle(surface);
    const leftBorder = parseFloat(styles.borderLeftWidth) || 0;
    const topBorder = parseFloat(styles.borderTopWidth) || 0;
    const width =
      bounds.width - leftBorder - (parseFloat(styles.borderRightWidth) || 0) - marker.width;
    const height =
      bounds.height - topBorder - (parseFloat(styles.borderBottomWidth) || 0) - marker.height;
    if (width <= 0 || height <= 0) return;
    return {
      left: bounds.left + leftBorder + marker.width / 2,
      top: bounds.top + topBorder + marker.height / 2,
      width,
      height,
    };
  }
  function move(event: PointerEvent) {
    if (!gesture || gesture.pointer !== event.pointerId || !surface) return;
    if (disabled) return finish(true);
    const bounds = surfaceTravel();
    if (!bounds) return;
    // Incremental fine movement allows Shift to change during a drag without a jump.
    const raw = {
      x:
        gesture.raw.x +
        (((event.clientX - gesture.clientX) / bounds.width) * (maximum(x) - minimum(x))) /
          (event.shiftKey ? 10 : 1),
      y:
        gesture.raw.y -
        (((event.clientY - gesture.clientY) / bounds.height) * (maximum(y) - minimum(y))) /
          (event.shiftKey ? 10 : 1),
    };
    gesture.clientX = event.clientX;
    gesture.clientY = event.clientY;
    gesture.raw = {
      x: bounded(raw.x, minimum(x), maximum(x)),
      y: bounded(raw.y, minimum(y), maximum(y)),
    };
    update({
      x: stepped(raw.x, minimum(x), maximum(x), x.step ?? 1),
      y: stepped(raw.y, minimum(y), maximum(y), y.step ?? 1),
    });
  }
  function press(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (disabled || gesture || axisInitial || event.button !== 0 || event.isPrimary === false)
      return;
    event.preventDefault();
    surface?.parentElement
      ?.querySelector<HTMLElement>('[role="slider"]')
      ?.focus({ preventScroll: true });
    gesture = {
      pointer: event.pointerId,
      initial: { ...current },
      last: { ...current },
      raw: { ...current },
      clientX: event.clientX,
      clientY: event.clientY,
      changed: false,
    };
    const onMarker =
      event.target instanceof Element && event.target.closest('.cinder-xy-pad__crosshair');
    if (!event.shiftKey && !onMarker && surface) {
      const bounds = surfaceTravel();
      if (bounds) {
        const raw = {
          x:
            minimum(x) + ((event.clientX - bounds.left) / bounds.width) * (maximum(x) - minimum(x)),
          y:
            maximum(y) - ((event.clientY - bounds.top) / bounds.height) * (maximum(y) - minimum(y)),
        };
        gesture.raw = {
          x: bounded(raw.x, minimum(x), maximum(x)),
          y: bounded(raw.y, minimum(y), maximum(y)),
        };
        update({
          x: stepped(raw.x, minimum(x), maximum(x), x.step ?? 1),
          y: stepped(raw.y, minimum(y), maximum(y), y.step ?? 1),
        });
      }
    }
  }
  function previewAxis(axis: 'x' | 'y', next: number) {
    if (gesture) return;
    axisInitial ??= { ...current };
    value = { ...current, [axis]: next };
    onValueChange?.({ ...value });
  }
  function finishAxis(axis: 'x' | 'y', next: number, cancel = false) {
    if (!axisInitial) return;
    const initial = axisInitial;
    axisInitial = undefined;
    const last = { ...current, [axis]: next };
    if (cancel) value = { ...initial };
    (cancel || same(initial, last) ? onValueCancel : onValueCommit)?.(cancel ? initial : last);
  }
  $effect(() => {
    if (!gesture) return;
    return listenToGesture({
      move,
      end: (event) => {
        if (gesture?.pointer === event.pointerId) finish();
      },
      cancel: (event) => {
        if (gesture?.pointer === event.pointerId) finish(true);
      },
      keydown: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(true);
        }
      },
      keyup: () => {},
      blur: () => finish(true),
    });
  });
  onDestroy(() => finish(true));
</script>

<div
  {...rest}
  class={classNames('cinder-xy-pad', className)}
  role="group"
  aria-label={field?.labelId ? undefined : label}
  aria-labelledby={field?.labelId}
  onfocusout={(event) => {
    onfocusout?.(event);
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      finish(true);
  }}
  data-cinder-disabled={disabled || undefined}
>
  <span class="cinder-xy-pad__label">{label}</span>
  <div
    bind:this={surface}
    class="cinder-xy-pad__surface"
    role="presentation"
    onpointerdown={press}
    data-cinder-active={gesture ? '' : undefined}
  >
    <span
      class="cinder-xy-pad__crosshair"
      aria-hidden="true"
      style:--_cinder-xy-x={position(current.x, minimum(x), maximum(x))}
      style:--_cinder-xy-y={1 - position(current.y, minimum(y), maximum(y))}
    ></span>
  </div>
  <div class="cinder-xy-pad__axes">
    <Slider
      mode="single"
      label={x.label}
      value={current.x}
      min={minimum(x)}
      max={maximum(x)}
      step={x.step ?? 1}
      fineStep={x.step === 0 ? (maximum(x) - minimum(x)) / 1000 : (x.step ?? 1)}
      pageStep={x.pageStep ?? ((x.step ?? 1) || (maximum(x) - minimum(x)) / 100) * 10}
      valueText={x.valueText ?? String}
      displayValue={x.displayValue ?? String}
      disabled={disabled || !!gesture}
      onValueChange={(next) => previewAxis('x', next)}
      onValueCommit={(next) => finishAxis('x', next)}
      onValueCancel={(next) => finishAxis('x', next, true)}
    />
    <Slider
      mode="single"
      label={y.label}
      value={current.y}
      min={minimum(y)}
      max={maximum(y)}
      step={y.step ?? 1}
      fineStep={y.step === 0 ? (maximum(y) - minimum(y)) / 1000 : (y.step ?? 1)}
      pageStep={y.pageStep ?? ((y.step ?? 1) || (maximum(y) - minimum(y)) / 100) * 10}
      valueText={y.valueText ?? String}
      displayValue={y.displayValue ?? String}
      disabled={disabled || !!gesture}
      onValueChange={(next) => previewAxis('y', next)}
      onValueCommit={(next) => finishAxis('y', next)}
      onValueCancel={(next) => finishAxis('y', next, true)}
    />
  </div>
</div>
