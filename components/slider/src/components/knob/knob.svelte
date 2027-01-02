<script lang="ts" module>
  export type { KnobProps } from './knob.types.ts';
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { listenToGesture } from '../slider/slider-gesture-events.ts';
  import { bounded, stepped, position, positionKey } from '../slider/position-input.ts';
  import type { KnobProps } from './knob.types.ts';
  import './knob.css';
  let {
    label,
    min = 0,
    value = $bindable(),
    max = 100,
    step = 1,
    pageStep,
    valueText,
    displayValue,
    labelVisible = true,
    valueVisible = true,
    icon,
    disabled: disabledProp = false,
    class: className,
    onValueChange,
    onValueCommit,
    onValueCancel,
    onEdit,
    onAssign,
    onkeydown,
    onpointerdown,
    onblur,
    ondblclick,
    oncontextmenu,
    ...rest
  }: KnobProps = $props();
  const field = getFormFieldContext();
  const disabled = $derived(disabledProp || (field?.disabled ?? false));
  const current = $derived(bounded(value ?? min, min, max));
  const fraction = $derived(position(current, min, max));
  let gesture = $state.raw<{
    pointer?: number;
    key?: string;
    y: number;
    raw: number;
    initial: number;
    last: number;
    changed: boolean;
  }>();
  function finish(cancel = false) {
    const previous = gesture;
    gesture = undefined;
    if (!previous?.changed) return;
    cancel ||= previous.last === previous.initial;
    if (cancel) value = previous.initial;
    (cancel ? onValueCancel : onValueCommit)?.(cancel ? previous.initial : previous.last);
  }
  function update(raw: number) {
    if (!gesture) return;
    gesture.raw = bounded(raw, min, max);
    const next = stepped(gesture.raw, min, max, step);
    if (next === gesture.last) return;
    gesture.changed = true;
    gesture.last = next;
    value = next;
    onValueChange?.(next);
  }
  function press(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    onpointerdown?.(event);
    if (
      event.defaultPrevented ||
      disabled ||
      gesture ||
      event.button !== 0 ||
      event.isPrimary === false
    )
      return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    gesture = {
      pointer: event.pointerId,
      y: event.clientY,
      raw: current,
      initial: current,
      last: current,
      changed: false,
    };
  }
  function move(event: PointerEvent) {
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (disabled) return finish(true);
    const delta = ((gesture.y - event.clientY) * (max - min)) / (event.shiftKey ? 1600 : 160);
    gesture.y = event.clientY;
    update(gesture.raw + delta);
  }
  function key(event: KeyboardEvent & { currentTarget: HTMLDivElement }) {
    onkeydown?.(event);
    if (event.defaultPrevented || disabled) return;
    if (event.key === 'Enter') {
      onEdit?.();
      return;
    }
    if (gesture?.pointer !== undefined || (event.repeat && !gesture)) return;
    const next = positionKey(gesture?.last ?? current, event, min, max, step, pageStep);
    if (next === undefined) return;
    event.preventDefault();
    gesture ??= {
      key: event.key,
      y: 0,
      raw: current,
      initial: current,
      last: current,
      changed: false,
    };
    update(next);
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
      keyup: (event) => {
        if (gesture?.key === event.key) finish();
      },
      blur: () => finish(gesture?.pointer !== undefined),
    });
  });
  onDestroy(() => finish(true));
</script>

<div class={classNames('cinder-knob', className)} data-cinder-disabled={disabled || undefined}>
  {#if icon}<span class="cinder-knob__icon" aria-hidden="true">{@render icon()}</span>{/if}
  <span class={labelVisible ? 'cinder-knob__label' : 'cinder-sr-only'}>{label}</span>
  <div
    {...rest}
    class="cinder-knob__control"
    role="slider"
    tabindex={disabled ? -1 : 0}
    aria-label={field?.labelId ? undefined : label}
    aria-labelledby={field?.labelId}
    aria-describedby={field?.describedBy}
    aria-invalid={field?.invalid}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={current}
    aria-valuetext={valueText?.(current) ?? displayValue?.(current) ?? String(current)}
    aria-disabled={disabled}
    aria-orientation="vertical"
    onpointerdown={press}
    onkeydown={key}
    onblur={(event) => {
      onblur?.(event);
      finish(gesture?.pointer !== undefined);
    }}
    ondblclick={(event) => {
      ondblclick?.(event);
      if (!event.defaultPrevented && !disabled) onEdit?.();
    }}
    oncontextmenu={(event) => {
      oncontextmenu?.(event);
      if (!event.defaultPrevented && !disabled && onAssign) {
        event.preventDefault();
        onAssign();
      }
    }}
    data-cinder-active={gesture ? '' : undefined}
  >
    <svg viewBox="0 0 90 90" aria-hidden="true">
      <g transform="rotate(132 45 45)" fill="none" stroke-width="4" stroke-linecap="round">
        <circle
          class="cinder-knob__track"
          cx="45"
          cy="45"
          r="36"
          pathLength="360"
          stroke-dasharray="276 360"
        />
        {#if fraction > 0}<circle
            class="cinder-knob__arc"
            cx="45"
            cy="45"
            r="36"
            pathLength="360"
            stroke-dasharray={`${fraction * 276} 360`}
          />{/if}
      </g>
    </svg>
    <span class="cinder-knob__dial"
      ><span class="cinder-knob__indicator" style:transform={`rotate(${fraction * 276 - 138}deg)`}
      ></span>{#if valueVisible}<span class="cinder-knob__value" aria-hidden="true"
          >{displayValue?.(current) ?? current}</span
        >{/if}</span
    >
  </div>
</div>
