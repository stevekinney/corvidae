export { Silent } from './durable-object-fixtures.ts';

type Environment = {
  SILENT: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

/** Forward every request to a `Silent` object that no helper instruments. */
export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    try {
      return await environment.SILENT.get(environment.SILENT.idFromName('plain')).fetch(request);
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), { status: 500 });
    }
  },
};
