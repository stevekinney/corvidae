/** The environment variable that turns workerd coverage on: a directory for the LCOV files. */
export const COVERAGE_VARIABLE = 'WORKERD_TESTING_COVERAGE';

/** The one place the runner reads the process environment: the coverage directory, if set. */
export function coverageVariable(): string | undefined {
  return process.env[COVERAGE_VARIABLE];
}
