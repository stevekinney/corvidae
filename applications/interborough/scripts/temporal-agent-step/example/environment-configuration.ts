/** The one place this example reads the process environment. */

/** The approval flow's PostgreSQL connection string. It can carry a password, so it is never an argument. */
export function databaseUrl(): string | undefined {
  return process.env['EXAMPLE_POSTGRES_URL'];
}
