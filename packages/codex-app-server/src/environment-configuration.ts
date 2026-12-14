/**
 * The environment the Codex child gets when the caller passes none: `PATH` and `HOME` only, so the
 * host's environment is never inherited wholesale. `HOME` is what finds the developer's Codex home
 * and sign-in; `PATH` is what finds the binary.
 */
export function defaultChildEnvironment(): Record<string, string> {
  const { PATH, HOME } = process.env;
  return { ...(PATH === undefined ? {} : { PATH }), ...(HOME === undefined ? {} : { HOME }) };
}
