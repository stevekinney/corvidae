export interface GeometryGateKey {
  route: string;
  width: number;
  pointer: 'fine' | 'touch';
  rule: string;
  subject: string;
}

/** Compare identities, folding repeated diagnostic observations of the same finding. */
export function compareGeometryAllowlist(
  findings: readonly GeometryGateKey[],
  allowlist: readonly GeometryGateKey[],
): { unexpected: GeometryGateKey[]; stale: GeometryGateKey[] } {
  const identity = ({ route, width, pointer, rule, subject }: GeometryGateKey): string =>
    JSON.stringify([route, width, pointer, rule, subject]);
  const observed = new Map(findings.map((finding) => [identity(finding), finding]));
  const allowed = new Map(allowlist.map((entry) => [identity(entry), entry]));
  if (allowed.size !== allowlist.length) throw new Error('Duplicate geometry allowlist entry');
  return {
    unexpected: [...observed].filter(([key]) => !allowed.has(key)).map(([, value]) => value),
    stale: [...allowed].filter(([key]) => !observed.has(key)).map(([, value]) => value),
  };
}

/** Detect entries that would never be selected by any current route slice. */
export function outOfScopeGeometryEntries(
  allowlist: readonly GeometryGateKey[],
  routes: ReadonlySet<string>,
  profiles: readonly Pick<GeometryGateKey, 'width' | 'pointer'>[],
  rules: ReadonlySet<string>,
): GeometryGateKey[] {
  return allowlist.filter(
    ({ route, width, pointer, rule }) =>
      !routes.has(route) ||
      !profiles.some((profile) => profile.width === width && profile.pointer === pointer) ||
      !rules.has(rule),
  );
}
