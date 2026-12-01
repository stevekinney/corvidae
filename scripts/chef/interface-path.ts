const INTERFACE_PATH =
  /^(?:applications\/interborough\/src\/(?:app|routes|views|styles)\/|components\/[^/]+\/src\/)/;
const NOT_INTERFACE = /\.(?:test|test-support|spec|playwright|bench)\.[cm]?[jt]sx?$|\.md$/;

/** Whether the path owns user interface behavior that requires review. */
export function isInterfacePath(path: string): boolean {
  return INTERFACE_PATH.test(path) && !NOT_INTERFACE.test(path);
}

/** The interface paths of a change: what needs a design verdict. */
export function interfacePaths(changed: readonly string[]): string[] {
  return changed.filter(isInterfacePath);
}
