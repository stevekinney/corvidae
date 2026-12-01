declare module 'cloudflare:workers' {
  export class DurableObject {
    protected ctx: {
      storage: {
        sql: { exec(query: string): { toArray(): Record<string, unknown>[] } };
      };
    };
    constructor(ctx: unknown, env: unknown);
  }
}
