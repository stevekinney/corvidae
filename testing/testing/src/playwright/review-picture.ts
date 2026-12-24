/**
 * Where a browser spec saves a picture that is for people to look at and is compared with nothing.
 *
 * It is beside the fixture sweep's captures, so CI uploads it from a passing run too. It is not
 * `CINDER_VISUAL_CAPTURE_DIRECTORY`: the visual renderer points that elsewhere and refuses an image
 * its inventory does not list. The path is taken from this file, so it is the same under the
 * repository's configuration and a package's own.
 */
import { resolve } from 'node:path';

const PICTURES = resolve(
  import.meta.dirname,
  '../../../../components/examples/browser/fixture-support/test-results/fixture-screenshots',
);

/** The path for the PNG `name` of the spec or component `group`. */
export function reviewPicturePath(group: string, name: string): string {
  return resolve(PICTURES, group, `${name}.png`);
}
