/** Props a test can change after hydration, as a parent component would. */
export function reactiveProps<Props extends object>(initial: Props): Props {
  const props = $state(initial);
  return props;
}
