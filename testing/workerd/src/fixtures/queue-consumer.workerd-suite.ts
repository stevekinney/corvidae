import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

type Message = { body: unknown; ack(): void };

let delivered: (body: unknown) => void = () => undefined;
const arrival = new Promise<unknown>((resolve) => {
  delivered = resolve;
});

/**
 * The suite's `queue` handler. The generated entry hands each batch that reaches the Worker to it,
 * as it hands `fetch` to the runner.
 */
export function queue(batch: { messages: Message[] }): void {
  for (const message of batch.messages) {
    delivered(message.body);
    message.ack();
  }
}

test('a message sent through a producer reaches the suite queue handler', async () => {
  const producer = env['JOBS'] as { send(body: unknown): Promise<void> };
  await producer.send({ job: 'index' });
  expect(await arrival).toEqual({ job: 'index' });
});
