/** Where this package reads the process environment: the Stripe key, and nothing else. */
export function stripeEnvironment(): { STRIPE_SECRET_KEY: string | undefined } {
  return { STRIPE_SECRET_KEY: process.env['STRIPE_SECRET_KEY'] };
}

/** The environment itself, for the command to remove the key from. */
export function processEnvironment(): Record<string, string | undefined> {
  return process.env;
}
