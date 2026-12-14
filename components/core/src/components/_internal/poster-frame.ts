/**
 * Moves a media element to the moment its poster frame is taken from, clamped to its length, and
 * says whether it moved. Nothing moves before the length is known: call it again once
 * `loadedmetadata` has fired. A negative or non-finite `seconds` never moves the element.
 */
export function seekToPosterFrame(element: HTMLMediaElement, seconds: number | undefined): boolean {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return false;
  const duration = element.duration;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  element.currentTime = Math.min(seconds, duration);
  return true;
}
