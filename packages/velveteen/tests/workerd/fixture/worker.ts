import {
  createApplication,
  fetchAssetSource,
} from "@lostgradient/velveteen/server";
import { manifest } from "./velveteen-manifest.js";
import { registry } from "./velveteen-registry.js";

type DurableObjectState = {
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
  };
};

type Environment = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  COUNTER: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

declare const WebSocketPair: new () => Record<
  string,
  { accept(): void; send(message: string): void }
>;

export class Counter {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(): Promise<Response> {
    const value = Number((await this.state.storage.get("count")) ?? 0) + 1;
    await this.state.storage.put("count", value);
    return new Response(String(value));
  }
}

let application: ReturnType<typeof createApplication> | undefined;

// The harness delivers every request at the runtime's own loopback address, whose port is not
// known before it starts, so this fixture takes its origin from the first request. A deployed
// Worker names its origin in its configuration.
const getApplication = (request: Request, environment: Environment) =>
  (application ??= createApplication({
    publicOrigin: new URL(request.url).origin,
    generation: { directory: "", manifest },
    registry,
    assets: fetchAssetSource(environment.ASSETS),
    platform: environment,
    mounts: {
      "/mounted": () => () => new Response("mounted Fetch service"),
      // An accepted WebSocket upgrade, which the application must hand to workerd untouched.
      "/socket": () => () => {
        const [client, server] = Object.values(new WebSocketPair());
        server!.accept();
        server!.send("connected");
        return new Response(null, {
          status: 101,
          webSocket: client,
        } as ResponseInit);
      },
    },
  }));

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    return (await getApplication(request, environment)).fetch(request);
  },
};
