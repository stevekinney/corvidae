/**
 * A child process that takes the instance guard named by its argument, reports `ready`, and holds it
 * until its standard input closes or it is killed.
 */
import { acquireGuard } from './instance-guard.ts';

const guard = await acquireGuard(Bun.argv[2]!);
process.stdout.write('ready\n');
await Bun.stdin.text();
await guard.release();
