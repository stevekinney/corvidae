import { COVERAGE_VARIABLE } from '../environment-configuration.ts';

/**
 * The one place the runner's fixtures read the process environment: the file the hung-suite
 * host writes its workerd child's process identifier to, which the parent test names.
 */
export function workerdProcessRecordFile(): string | undefined {
  return process.env['WORKERD_TESTING_PID_FILE'];
}

/** This process's environment, with the coverage variable set to `value` or removed. */
export function environmentWithCoverage(
  value: string | undefined,
): Record<string, string | undefined> {
  const { [COVERAGE_VARIABLE]: _inherited, ...rest } = process.env;
  return value === undefined ? rest : { ...rest, [COVERAGE_VARIABLE]: value };
}
