export default {
  async fetch(_request: Request, environment: { GREETING?: string }): Promise<Response> {
    const upstream = await fetch('https://upstream.test/from-auxiliary');
    return new Response(`${environment.GREETING ?? 'no greeting'} via ${await upstream.text()}`);
  },
};
