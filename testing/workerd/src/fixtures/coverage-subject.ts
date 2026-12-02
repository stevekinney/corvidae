export function calledFunction(value: number): number {
  const doubled = value * 2;
  return doubled + 1;
}

export function neverCalledFunction(value: number): number {
  const tripled = value * 3;
  return tripled - 1;
}
