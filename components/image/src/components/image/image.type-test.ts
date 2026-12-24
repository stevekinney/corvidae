/**
 * Compile-time regression tests for ImageProps.
 * svelte-check processes this file; tsc does not (it excludes .svelte imports).
 *
 * Image passes the `<img>` element's own load and error events straight through, so it names them
 * as the DOM does. The camelCase names would promise events of Image's own.
 */
import type { ImageProps } from './image.types.ts';

const nativeHandlersAccepted: ImageProps = {
  src: '/photo.jpg',
  alt: 'Photo',
  onload: () => {},
  onerror: () => {},
};

// @ts-expect-error - the load event keeps its DOM name
const camelCaseLoadRejected: ImageProps = { src: '/photo.jpg', alt: 'Photo', onLoad: () => {} };

// @ts-expect-error - the error event keeps its DOM name
const camelCaseErrorRejected: ImageProps = { src: '/photo.jpg', alt: 'Photo', onError: () => {} };

void nativeHandlersAccepted;
void camelCaseLoadRejected;
void camelCaseErrorRejected;
