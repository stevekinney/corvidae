import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

const entry = new URL('./workerd-fixture.test-support.ts', import.meta.url).pathname;
const message = JSON.stringify({
  jsonrpc: '2.0',
  method: 'portable.echo',
  params: { message: 'portable' },
  id: 1,
});

test('serves JSON-RPC over HTTP and a Worker WebSocketPair', async () => {
  await withWorker({ entry }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://smoke.test/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: message,
    });
    expect(await response.json()).toMatchObject({ result: { message: 'portable' } });

    const upgrade = await dispatchFetch('https://smoke.test/jsonrpc', {
      headers: { upgrade: 'websocket' },
    });
    expect(upgrade.status).toBe(101);
    const socket = upgrade.webSocket;
    expect(socket).toBeDefined();
    socket!.accept();
    const reply = new Promise<string>((resolve, reject) => {
      socket!.addEventListener(
        'message',
        (event) => {
          if (typeof event.data !== 'string') {
            reject(new Error('Worker WebSocket returned a non-text frame'));
            return;
          }
          resolve(event.data);
        },
        { once: true },
      );
      socket!.addEventListener('error', () => reject(new Error('Worker WebSocket failed')), {
        once: true,
      });
    });
    socket!.send(message);
    expect(JSON.parse(await reply)).toMatchObject({ result: { message: 'portable' } });
    socket!.close();
  });
});
