import type { SliderMode, SliderValue } from './slider.types.ts';

export function decimalsFromStep(s: number): number {
  if (!Number.isFinite(s) || s <= 0) return 0;
  const text = String(s);
  const dot = text.indexOf('.');
  return dot >= 0 ? text.length - dot - 1 : 0;
}

export function clampToBounds(raw: number, min: number, max: number): number {
  if (raw === Infinity) return max;
  if (raw === -Infinity || Number.isNaN(raw)) return min;
  return Math.max(min, Math.min(max, raw));
}

export function normalizeValueForMode(
  nextValue: SliderValue,
  mode: SliderMode,
  min: number,
  max: number,
): SliderValue {
  if (mode === 'range') {
    const [rawLow, rawHigh] = Array.isArray(nextValue) ? nextValue : [min, max];
    const first = clampToBounds(rawLow, min, max);
    const second = clampToBounds(rawHigh, min, max);
    return first <= second ? [first, second] : [second, first];
  }
  return clampToBounds(Array.isArray(nextValue) ? nextValue[0] : nextValue, min, max);
}

/** Snap a raw value: clamp into `[min, max]`, then to the nearest tick or step. */
export function snap(
  raw: number,
  min: number,
  max: number,
  safeStep: number,
  tickList: number[] | null,
): number {
  const clamped = clampToBounds(raw, min, max);
  // `min` and `max` are always reachable, regardless of step alignment.
  // Without this, a non-divisible step (e.g. `min=0, max=100, step=30`)
  // would let Home/End or a clamped overshoot snap to 90 instead of 100,
  // creating a mismatch with `aria-valuemax`.
  if (clamped === min || clamped === max) return clamped;
  if (tickList && tickList.length > 0) {
    let nearest = tickList[0]!;
    let nearestDelta = Math.abs(clamped - nearest);
    for (const tick of tickList) {
      const delta = Math.abs(clamped - tick);
      if (delta < nearestDelta) {
        nearest = tick;
        nearestDelta = delta;
      }
    }
    return nearest;
  }
  if (safeStep === 0) return clamped;
  const stepped = Math.round((clamped - min) / safeStep) * safeStep + min;
  const decimals = decimalsFromStep(safeStep);
  const rounded = Number(stepped.toFixed(decimals));
  return clampToBounds(rounded, min, max);
}

// A fraction in [0, 1] along the value range, not a percentage. The CSS
// maps this fraction onto an inset travel interval — `--_cinder-slider-travel`
// — rather than the track's full width, so a value of 0 or 1 lands the
// thumb's *center* half a thumb-width in from the track edge. That keeps
// the thumb's rendered border box inside the root's layout bounds at
// min/max instead of overhanging by half its diameter (COR-291).
export function fractionOf(numeric: number, min: number, max: number): number {
  if (max === min) return 0;
  return (numeric - min) / (max - min);
}

function neighborTick(current: number, direction: 1 | -1, tickList: number[] | null): number {
  if (!tickList || tickList.length === 0) return current;
  if (direction === 1) {
    for (const tick of tickList) if (tick > current) return tick;
    return tickList.at(-1) ?? current;
  }
  for (let index = tickList.length - 1; index >= 0; index--) {
    const tick = tickList[index]!;
    if (tick < current) return tick;
  }
  return tickList[0] ?? current;
}

/**
 * Advance from `current` toward `direction` by at least `distance` of value,
 * landing on a tick. Guarantees at least one tick of movement so PageUp/PageDown
 * stays functional when tick spacing exceeds `pageStep`.
 */
function tickPageJump(
  current: number,
  distance: number,
  direction: 1 | -1,
  tickList: number[] | null,
): number {
  if (!tickList || tickList.length === 0) return current;
  const target = current + direction * distance;
  let candidate = neighborTick(current, direction, tickList);
  while (true) {
    const stepped = neighborTick(candidate, direction, tickList);
    if (stepped === candidate) break;
    const passedTarget = direction === 1 ? stepped > target : stepped < target;
    if (passedTarget) break;
    candidate = stepped;
  }
  return candidate;
}

export function keyboardValue(
  current: number,
  key: string,
  min: number,
  max: number,
  safeStep: number,
  safePageStep: number,
  tickList: number[] | null,
  isRightToLeft: boolean,
): number | undefined {
  const hasTickArray = tickList !== null && tickList.length > 0;
  const horizontalStepDirection: 1 | -1 = isRightToLeft ? -1 : 1;
  let next = current;
  switch (key) {
    case 'ArrowRight':
      next = hasTickArray
        ? neighborTick(current, horizontalStepDirection, tickList)
        : current + horizontalStepDirection * safeStep;
      break;
    case 'ArrowLeft':
      next = hasTickArray
        ? neighborTick(current, horizontalStepDirection === 1 ? -1 : 1, tickList)
        : current - horizontalStepDirection * safeStep;
      break;
    case 'ArrowUp':
      next = hasTickArray ? neighborTick(current, 1, tickList) : current + safeStep;
      break;
    case 'ArrowDown':
      next = hasTickArray ? neighborTick(current, -1, tickList) : current - safeStep;
      break;
    case 'PageUp':
      next = hasTickArray
        ? tickPageJump(current, safePageStep, 1, tickList)
        : current + safePageStep;
      break;
    case 'PageDown':
      next = hasTickArray
        ? tickPageJump(current, safePageStep, -1, tickList)
        : current - safePageStep;
      break;
    case 'Home':
      next = min;
      break;
    case 'End':
      next = max;
      break;
    default:
      return undefined;
  }
  return next;
}

/** A thumb's input spans the track and is as tall as the thumb it draws, which is round. */
function thumbSizeOf(track: HTMLElement): number {
  return (
    track.querySelector<HTMLElement>('.cinder-slider__thumb')?.getBoundingClientRect().height ?? 0
  );
}

/** Match the CSS travel interval, inset by half the rendered thumb width (COR-291). */
export function pointerValue(
  track: HTMLElement | undefined,
  clientX: number,
  min: number,
  max: number,
  isRightToLeft: boolean,
): number {
  if (!track) return min;
  const rect = track.getBoundingClientRect();
  if (rect.width === 0) return min;
  const thumbSize = Math.min(thumbSizeOf(track), rect.width);
  const travelWidth = rect.width - thumbSize;
  const travelStart = rect.left + thumbSize / 2;
  const physicalRatio =
    travelWidth === 0 ? 0 : Math.max(0, Math.min(1, (clientX - travelStart) / travelWidth));
  const ratio = isRightToLeft ? 1 - physicalRatio : physicalRatio;
  return min + ratio * (max - min);
}

export function chooseNearestThumb(
  raw: number,
  lowValue: number,
  highValue: number,
): 'low' | 'high' {
  const distanceLow = Math.abs(raw - lowValue);
  const distanceHigh = Math.abs(raw - highValue);
  if (distanceLow === distanceHigh) {
    return raw < (lowValue + highValue) / 2 ? 'low' : 'high';
  }
  return distanceLow < distanceHigh ? 'low' : 'high';
}

/** Incremental drag math preserves sub-step movement and modifier transitions. */
export function finePointerValue(
  track: HTMLElement,
  event: Pick<PointerEvent, 'clientX' | 'shiftKey'>,
  previous: { clientX: number; raw: number },
  min: number,
  max: number,
  isRightToLeft: boolean,
): number {
  const width = track.getBoundingClientRect().width;
  const travel = width - Math.min(width, thumbSizeOf(track));
  const delta = travel > 0 ? (event.clientX - previous.clientX) / travel : 0;
  return clampToBounds(
    previous.raw + (delta * (max - min) * (isRightToLeft ? -1 : 1)) / (event.shiftKey ? 10 : 1),
    min,
    max,
  );
}

/** Build display-only tick marks without looping for continuous steps. */
export function sliderTickMarks(
  tickList: number[] | null,
  ticks: boolean | number[] | undefined,
  min: number,
  max: number,
  step: number,
): number[] {
  if (tickList) return tickList;
  if (ticks !== true || step === 0) return [];
  const marks: number[] = [];
  const decimals = decimalsFromStep(step);
  for (let value = min; value <= max + step / 2; value += step) {
    const snapped = Number(value.toFixed(decimals));
    if (snapped <= max) marks.push(snapped);
  }
  return marks;
}

/** Visible formatting is independent from each thumb's accessible formatter. */
export function sliderVisibleValue(value: SliderValue, unit: string | undefined): string {
  const formatted = (next: number) => (unit ? `${next} ${unit}` : String(next));
  return Array.isArray(value) ? `${formatted(value[0])}–${formatted(value[1])}` : formatted(value);
}
