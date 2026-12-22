import { optionalContext } from '@lostgradient/foundation/_internal/optional-context.ts';
import { createContext } from 'svelte';

/**
 * Lets a wrapping form control hear each edit as it lands in the rich surface, ahead of the
 * debounced `value`, so a form built in between still carries it. Package-internal on purpose.
 */
const [getStrict, setRaw, hasListener] = createContext<() => void>();

export function setDocumentEditListener(listener: () => void): void {
  setRaw(listener);
}

export const getDocumentEditListener: () => (() => void) | undefined = optionalContext(
  getStrict,
  hasListener,
);
