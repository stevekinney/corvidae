/** A Durable Object that counts its requests, so a reused stub shows up as a rising count. */
export class Counter {
  #count = 0;

  fetch(): Response {
    this.#count += 1;
    return new Response(String(this.#count));
  }
}
