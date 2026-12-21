import type { CodexReading, GetAccountRateLimitsResponse } from '@lostgradient/codex-app-server';
import type { QuotaMeasurement } from '@lostgradient/model-connections';

function isPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

/**
 * The quota a Codex rate-limit reading supports, in the shape `parseDiscoveryResponse` takes, or
 * `undefined` when Codex did not report one. `undefined` means unknown, never zero and never
 * unlimited: a refused read (an environment credential has no account), a malformed answer, a
 * missing window and a percentage outside 0 to 100 all give it. The remaining share is the whole
 * limit (100 percent) less what Codex says is used in its primary window, measured in percent.
 * `observedAt` is the host's own clock reading, so the measurement can age into `stale`.
 */
export function codexQuotaOf(
  reading: CodexReading<GetAccountRateLimitsResponse>,
  observedAt: number,
): QuotaMeasurement | undefined {
  if (reading.status !== 'known') return undefined;
  // A `known` answer can still carry nothing: the value is read as untrusted.
  const value: unknown = reading.value;
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'rateLimits')) {
    return undefined;
  }
  const snapshot: unknown = Reflect.get(value, 'rateLimits');
  if (typeof snapshot !== 'object' || snapshot === null || !Object.hasOwn(snapshot, 'primary')) {
    return undefined;
  }
  const window: unknown = Reflect.get(snapshot, 'primary');
  if (typeof window !== 'object' || window === null || !Object.hasOwn(window, 'usedPercent')) {
    return undefined;
  }
  const used: unknown = Reflect.get(window, 'usedPercent');
  if (!isPercent(used)) return undefined;
  return { remaining: 100 - used, limit: 100, unit: 'percent', source: 'codex', observedAt };
}
