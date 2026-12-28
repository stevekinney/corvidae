/**
 * Words another program sent. A control, a mark of text direction, half a character or a line
 * separator changes how the words around it read, so the host refuses them from a paired Worker and
 * the page marks them in what a refused program sent.
 */
const UNPRINTED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** `words` with a mark in place of each character that isn't plain text. */
export const markUnprinted = (words: string): string => words.replaceAll(UNPRINTED, '\uFFFD');

/** Whether every character of `words` is plain text. */
export const isPlainText = (words: string): boolean => words.search(UNPRINTED) === -1;
