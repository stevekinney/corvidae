import { DurableObject } from 'cloudflare:workers';

type Environment = {
  SQL_OBJECT: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  RPC_OBJECT: {
    idFromName(name: string): unknown;
    get(id: unknown): { add(left: number, right: number): Promise<number> };
  };
};

export class SqlObject {
  constructor(private readonly state: { storage: { sql: { exec(query: string): unknown } } }) {}

  async fetch(): Promise<Response> {
    const cursor = this.state.storage.sql.exec('select 1 as value') as {
      toArray(): { value: number }[];
    };
    return new Response(String(cursor.toArray()[0]?.value));
  }
}

export class Calculator extends DurableObject {
  add(left: number, right: number): number {
    return left + right;
  }
}

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/sql') {
      return environment.SQL_OBJECT.get(environment.SQL_OBJECT.idFromName('fixture')).fetch(
        request,
      );
    }
    if (url.pathname === '/rpc') {
      const stub = environment.RPC_OBJECT.get(environment.RPC_OBJECT.idFromName('fixture'));
      return new Response(String(await stub.add(2, 3)));
    }
    return new Response('runtime modules');
  },
};
