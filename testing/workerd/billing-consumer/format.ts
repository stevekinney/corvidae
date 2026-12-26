const longDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** An ISO 8601 time as a date, such as "March 3, 2027". */
export function inWords(time: string): string {
  return longDate.format(new Date(time));
}

/** An amount in cents as money, such as "$12.00". For currencies that have cents. */
export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount / 100);
}
