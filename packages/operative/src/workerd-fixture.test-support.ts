import { runRuntimeSmoke } from './runtime-smoke.ts';

export default {
  async fetch(): Promise<Response> {
    await runRuntimeSmoke();
    return new Response('ok');
  },
};
