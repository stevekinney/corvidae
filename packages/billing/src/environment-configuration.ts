/**
 * Where this package reads the process environment. The command reads the Stripe key from it and
 * then removes it, so it is handed out whole rather than copied.
 */
export function processEnvironment(): Record<string, string | undefined> {
  return process.env;
}
