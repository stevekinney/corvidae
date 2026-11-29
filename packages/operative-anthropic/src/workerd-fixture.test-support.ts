import { runRuntimeSmoke } from './runtime-smoke.ts';

export default {
  async fetch(): Promise<Response> {
    await runRuntimeSmoke(globalThis.fetch);
    return new Response('ok');
  },
};
