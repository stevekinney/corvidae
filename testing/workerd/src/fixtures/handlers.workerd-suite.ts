import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import worker from '../fixture-worker.ts';
import {
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  getQueueResult,
  waitOnExecutionContext,
} from '../runtime.ts';
import { gates, settled } from './handler-gates.ts';

type Environment = Parameters<typeof worker.scheduled>[1];
const environment = env as unknown as Environment;
type Batch = Parameters<typeof worker.queue>[0];

type Row = { cron: string; scheduled_time: number };

describe('execution context', () => {
  test('waits for every waitUntil promise a handler registered', async () => {
    const context = createExecutionContext();
    const response = await worker.fetch(
      new Request('https://handlers.test/wait-until'),
      environment,
      context,
    );
    expect(await response.text()).toBe('registered');
    expect(settled).toEqual([]);
    const waiting = waitOnExecutionContext(context);
    gates.second.open();
    gates.first.open();
    await waiting;
    expect(settled).toEqual(['second', 'first']);
  });
});

describe('scheduled', () => {
  test('a scheduled handler writes to D1 with the controller it was given', async () => {
    const controller = createScheduledController({
      scheduledTime: new Date('2026-01-02T03:04:05.000Z'),
      cron: '*/5 * * * *',
    });
    await worker.scheduled(controller, environment);
    const row = await environment.DB.prepare('select cron, scheduled_time from runs').first<Row>();
    expect(row).toEqual({ cron: '*/5 * * * *', scheduled_time: 1767323045000 });
  });
});

describe('queue', () => {
  test('a queue handler acks one message, retries one with a delay and leaves one', async () => {
    const timestamp = new Date('2026-01-02T03:04:05.000Z');
    const batch = createMessageBatch('jobs', [
      { id: 'acked', timestamp, body: 'ack' },
      { id: 'retried', timestamp, body: 'retry' },
      { id: 'left', timestamp, body: 'leave', attempts: 3 },
    ]);
    const context = createExecutionContext();
    await worker.queue(batch as unknown as Batch, environment);
    expect(await getQueueResult(batch, context)).toEqual({
      outcome: 'ok',
      ackAll: false,
      retryBatch: { retry: false },
      explicitAcks: ['acked'],
      retryMessages: [{ msgId: 'retried', delaySeconds: 30 }],
    });
  });
});

describe('bindings', () => {
  test('a KV namespace holds what the Worker stored', async () => {
    const response = await worker.fetch(
      new Request('https://handlers.test/kv'),
      environment,
      createExecutionContext(),
    );
    expect(await response.text()).toBe('stored');
    expect(await environment.KV.get('fixture')).toBe('stored');
  });

  test('a queue producer accepts a message', async () => {
    await environment.QUEUE.send({ record: 'from the suite' });
  });

  test('an auxiliary Worker answers through its service binding', async () => {
    const response = await environment.AUX.fetch(new Request('https://auxiliary.test/'));
    expect(await response.text()).toBe('hello via stubbed /from-auxiliary');
  });
});
