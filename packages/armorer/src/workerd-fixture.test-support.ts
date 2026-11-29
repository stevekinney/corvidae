import * as protocol from './protocol/index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

export default {
  async fetch(): Promise<Response> {
    await runRuntimeSmoke();
    if (Object.keys(protocol).length === 0) throw new Error('Armorer protocol has no exports.');
    return new Response('ok');
  },
};
