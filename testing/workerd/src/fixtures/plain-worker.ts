/** A Worker that imports nothing from Node, so it runs with no compatibility flag. */
export default {
  fetch(): Response {
    return new Response('plain');
  },
};
