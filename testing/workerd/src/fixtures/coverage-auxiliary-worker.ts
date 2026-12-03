export function auxiliaryCalled(value: number): number {
  const quadrupled = value * 4;
  return quadrupled + 1;
}

export default {
  fetch(): Response {
    return new Response(String(auxiliaryCalled(2)));
  },
};
