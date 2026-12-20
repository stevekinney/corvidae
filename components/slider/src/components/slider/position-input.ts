/** Numeric input shared by rotary and two-axis controls. */
export function bounded(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isNaN(value) ? min : value));
}
export function stepped(value: number, min: number, max: number, step: number): number {
  const next = bounded(value, min, max);
  if (next === min || next === max || !Number.isFinite(step) || step <= 0) return next;
  return bounded(Number((min + Math.round((next - min) / step) * step).toPrecision(15)), min, max);
}
export function position(value: number, min: number, max: number): number {
  return max > min ? (bounded(value, min, max) - min) / (max - min) : 0;
}
export function positionKey(
  value: number,
  event: KeyboardEvent,
  min: number,
  max: number,
  step: number,
  pageStep?: number,
): number | undefined {
  if (event.key === 'Home') return min;
  if (event.key === 'End') return max;
  const increment =
    Number.isFinite(step) && step > 0 ? step : (max - min) / (event.shiftKey ? 1000 : 100);
  const page =
    pageStep !== undefined && Number.isFinite(pageStep) && pageStep > 0 ? pageStep : increment * 10;
  switch (event.key) {
    case 'ArrowUp':
    case 'ArrowRight':
      return value + increment;
    case 'ArrowDown':
    case 'ArrowLeft':
      return value - increment;
    case 'PageUp':
      return value + page;
    case 'PageDown':
      return value - page;
    default:
      return undefined;
  }
}
