/**
 * The class a connection read from a provider's own error before it dropped that error's text, kept
 * for the errors the connection creates. It is held here rather than read from a field, so nothing a
 * response body or another error carries can state it.
 */
import type { ErrorClassification } from './fallover/types.ts';

export const recordedClassifications = new WeakMap<object, ErrorClassification>();
