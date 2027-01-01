/**
 * `values` in order, without the later ones that `by` names the same. Hosts and stored keys may
 * repeat an entry, and a list on the page can show each only once.
 */
export function firstOfEach<Value>(
  values: readonly Value[],
  by: (value: Value) => unknown = (value) => value,
): Value[] {
  const seen = new Set<unknown>();
  return values.filter((value) => {
    const name = by(value);
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}
