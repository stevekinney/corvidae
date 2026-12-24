/** `Retry-After` as RFC 9110 section 10.2.3 defines it: delay seconds or an HTTP-date. */

/** The longest delay reported. A push service asking for more is reported as asking for this. */
export const MAXIMUM_RETRY_AFTER_SECONDS = 86_400;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SHORT_DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const LONG_DAY = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
const MONTH = `(?<month>${MONTHS.join('|')})`;
const TIME = '(?<hour>\\d{2}):(?<minute>\\d{2}):(?<second>\\d{2})';

/** The three forms a recipient must accept (RFC 9110 section 5.6.7). */
const DATE_FORMS = [
  new RegExp(`^${SHORT_DAY}, (?<day>\\d{2}) ${MONTH} (?<year>\\d{4}) ${TIME} GMT$`),
  new RegExp(`^${LONG_DAY}, (?<day>\\d{2})-${MONTH}-(?<year>\\d{2}) ${TIME} GMT$`),
  new RegExp(`^${SHORT_DAY} ${MONTH} (?<day>\\d{2}| \\d) ${TIME} (?<year>\\d{4})$`),
];

/** The instant an HTTP-date names, in milliseconds, or `undefined` when the value is not one. */
function httpDate(value: string, now: number): number | undefined {
  const match = DATE_FORMS.map((form) => form.exec(value)).find((found) => found !== null);
  const parts = match?.groups;
  if (parts === undefined) return undefined;
  let year = Number(parts['year']);
  if (parts['year']?.length === 2) {
    // A two-digit year more than 50 years ahead names the last century.
    const currentYear = new Date(now).getUTCFullYear();
    year += currentYear - (currentYear % 100);
    if (year - currentYear > 50) year -= 100;
  }
  const month = MONTHS.indexOf(parts['month'] ?? '');
  const day = Number(parts['day']);
  const hour = Number(parts['hour']);
  const minute = Number(parts['minute']);
  const second = Number(parts['second']);
  if (hour > 23 || minute > 59 || second > 60) return undefined;
  const midnight = new Date(Date.UTC(year, month, day));
  if (midnight.getUTCMonth() !== month || midnight.getUTCDate() !== day) return undefined;
  return midnight.getTime() + ((hour * 60 + minute) * 60 + second) * 1000;
}

/**
 * The delay in whole seconds, from 0 to {@link MAXIMUM_RETRY_AFTER_SECONDS}, or `undefined` when
 * the header is absent or is neither form. A date already past is a delay of 0.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) return Math.min(Number(value), MAXIMUM_RETRY_AFTER_SECONDS);
  const date = httpDate(value, now);
  if (date === undefined) return undefined;
  return Math.min(Math.max(Math.ceil((date - now) / 1000), 0), MAXIMUM_RETRY_AFTER_SECONDS);
}
