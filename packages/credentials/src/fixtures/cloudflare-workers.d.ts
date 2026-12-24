/**
 * `cloudflare:workers` as the suites and the README use it. The class is the one
 * `@cloudflare/workers-types` publishes; the package's global declarations would replace Bun's.
 */
declare module 'cloudflare:workers' {
  /** The Worker's bindings, readable from any module without a request in hand. */
  export const env: Record<string, unknown>;
  export const DurableObject: typeof import('@cloudflare/workers-types').CloudflareWorkersModule.DurableObject;
}
