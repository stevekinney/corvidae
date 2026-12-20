/** Private authority to retain a historical chat during a saved-agent cutover. */
const admissions = new WeakSet<object>();

export function admitScheduleRename(renameFrom: string): { readonly renameFrom: string } {
  const admission = { renameFrom };
  admissions.add(admission);
  return admission;
}

export function isAdmittedScheduleRename(value: object): boolean {
  return admissions.has(value);
}
