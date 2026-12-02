declare module 'cloudflare:workers' {
  /** The Worker's bindings, readable from any module without a request in hand. */
  export const env: Record<string, unknown>;

  export class DurableObject {
    protected ctx: {
      storage: {
        sql: { exec(query: string): { toArray(): Record<string, unknown>[] } };
        get(key: string): Promise<unknown>;
        put(key: string, value: unknown): Promise<void>;
      };
    };
    constructor(ctx: unknown, env: unknown);
  }
}

declare module 'virtual:workerd-testing-fixture-dependency' {
  /** The original dependency. A test replaces it through `modules`, so the original never loads. */
  export const label: string;
}
