/**
 * The one place the runner's fixtures read the process environment: the file the hung-suite
 * host writes its workerd child's process identifier to, which the parent test names.
 */
export function workerdProcessRecordFile(): string | undefined {
  return process.env['WORKERD_TESTING_PID_FILE'];
}
