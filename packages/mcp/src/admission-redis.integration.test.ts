import { runWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { RedisClient } from 'bun';
import { afterAll, expect, test } from 'bun:test';
import { createRedisAdmissionStore, type AdmissionRedisClient } from './http.ts';

// Own the disposable service so every integration lane has the same prerequisites.
const native = Bun.which('redis-server');
let cleanup: () => Promise<void> = async () => {};
afterAll(async () => {
  await cleanup();
});
async function docker(...parameters: string[]) {
  const result = await runWithHangGuard(['docker', ...parameters]);
  if (!result.success)
    throw new Error(`Redis container command failed: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

let address: string;
try {
  if (native) {
    const reservation = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
    const port = reservation.port;
    reservation.stop(true);
    const server = spawnWithHangGuard(
      [native, '--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no'],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    cleanup = async () => {
      server.kill();
      await server.exited;
    };
    address = `redis://127.0.0.1:${port}`;
  } else {
    const container = `mcp-redis-${crypto.randomUUID()}`;
    await docker(
      'run',
      '--detach',
      '--rm',
      '--name',
      container,
      '--publish',
      '127.0.0.1::6379',
      'redis:7.4-alpine',
    );
    cleanup = async () => {
      await docker('rm', '--force', container);
    };
    const mapping = await docker('port', container, '6379/tcp');
    const match = /^127\.0\.0\.1:(\d+)\s*$/.exec(mapping);
    if (!match) throw new Error('Disposable Redis port was not published');
    address = `redis://127.0.0.1:${match[1]}`;
  }
  await waitUntil(
    async () => {
      const probe = new RedisClient(address, { autoReconnect: false, connectionTimeout: 500 });
      try {
        await probe.connect();
        return (await probe.send('PING', [])) === 'PONG';
      } catch {
        return false;
      } finally {
        probe.close();
      }
    },
    { message: 'disposable Redis readiness' },
  );
} catch (error) {
  await cleanup();
  throw error;
}

function store(client: RedisClient) {
  const protocol: AdmissionRedisClient = {
    eval: (script, options) =>
      client.send('EVAL', [
        script,
        String(options.keys.length),
        ...options.keys,
        ...options.arguments,
      ]),
  };
  return createRedisAdmissionStore(protocol);
}

test('independent Redis clients share atomic windows, failed-auth counts and expiring slots', async () => {
  const firstClient = new RedisClient(address);
  const secondClient = new RedisClient(address);
  const prefix = `mcp-integration:${crypto.randomUUID()}`;
  const windowKey = `${prefix}:window`;
  const failureKey = `${prefix}:failed-auth`;
  const slotKey = `${prefix}:slot`;
  try {
    const first = store(firstClient);
    const second = store(secondClient);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 ? first : second).consume(windowKey, 3, 1000),
      ),
    );
    expect(results.filter((result) => result === 0)).toHaveLength(3);
    await first.consume(failureKey, 2, 1000);
    await second.consume(failureKey, 2, 1000);
    expect(await first.count(failureKey, 1000)).toBe(2);
    const slots = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 ? first : second).acquire(slotKey, 2, 1000),
      ),
    );
    expect(slots.filter(Boolean)).toHaveLength(2);
    const identifiers = slots.filter((slot): slot is string => slot !== null);
    await first.release(slotKey, identifiers[0]!);
    expect(await second.renew(slotKey, identifiers[0]!, 1000)).toBe(false);
    expect(await second.renew(slotKey, identifiers[1]!, 1000)).toBe(true);
    // Advance only this test's Redis lease scores, exercising server-clock expiry without sleeps.
    await firstClient.send('ZADD', [slotKey, '0', identifiers[1]!]);
    expect(await first.renew(slotKey, identifiers[1]!, 1000)).toBe(false);
    expect(await first.acquire(slotKey, 2, 1000)).not.toBeNull();
    await firstClient.send('PEXPIREAT', [slotKey, '1']);
    expect(await second.renew(slotKey, identifiers[1]!, 1000)).toBe(false);
    expect(await second.acquire(slotKey, 2, 1000)).not.toBeNull();
  } finally {
    await firstClient.send('DEL', [windowKey, failureKey, slotKey]);
    firstClient.close();
    secondClient.close();
  }
});
