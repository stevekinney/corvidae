import { createRuntimeSmokeHandler } from './runtime-smoke.ts';

const handler = createRuntimeSmokeHandler();

type WorkerSocket = WebSocket & { accept(): void };
declare const WebSocketPair: new () => { 0: WorkerSocket; 1: WorkerSocket };

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade') !== 'websocket') return handler(request);
    const pair = new WebSocketPair();
    const server = pair[1];
    let upgraded = false;
    const accepted = await handler.upgrade(request, {
      upgrade(_request, { data }) {
        const socket = {
          data,
          send: (message: string) => server.send(message),
          close: (code?: number, reason?: string) => server.close(code, reason),
        };
        server.accept();
        handler.websocket.open(socket);
        server.addEventListener('message', (event) => {
          if (typeof event.data === 'string') handler.websocket.message(socket, event.data);
        });
        server.addEventListener('close', () => handler.websocket.close(socket));
        upgraded = true;
        return true;
      },
    });
    if (!accepted || !upgraded) return new Response('Upgrade rejected', { status: 400 });
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  },
};
