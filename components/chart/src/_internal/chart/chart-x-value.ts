import type { ChartXValue } from '../../components/chart.types.ts';
import { normalizeXValue, type NormalizedXValue } from './chart-model-utilities.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/;

/**
 * Normalizes an x value a caller passed beside the data (a reference line, a marker, `selectedX`)
 * against the data's own kind. JSON has no date, so an ISO 8601 string names a point on a date
 * axis.
 */
export function normalizeAgainstKind(
  value: ChartXValue,
  kind: NormalizedXValue['kind'] | undefined,
): NormalizedXValue {
  if (kind === 'date' && typeof value === 'string' && ISO_DATE.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return normalizeXValue(date);
  }
  if (value instanceof Date && Number.isNaN(value.getTime())) {
    return { raw: value, key: 'date:invalid', label: '', comparable: Number.NaN, kind: 'date' };
  }
  return normalizeXValue(value);
}
