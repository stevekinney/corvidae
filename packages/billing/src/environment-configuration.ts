/** Where this package reads the process environment: the Stripe key, and nothing else. */
export function stripeEnvironment(): { STRIPE_SECRET_KEY: string | undefined } {
  return { STRIPE_SECRET_KEY: process.env['STRIPE_SECRET_KEY'] };
}
