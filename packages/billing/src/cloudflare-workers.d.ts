/** `cloudflare:workers` as the workerd suite uses it. */
declare module 'cloudflare:workers' {
  /** The Worker's bindings, readable from any module without a request in hand. */
  export const env: Record<string, unknown>;
}
