/**
 * Shared `suppressRemoteImages` fixtures, run against the synchronous renderer, the
 * async fallback and the real worker so every path satisfies the same cases.
 */

import type { RenderOptions } from './types.js';

export interface RemoteImageFixture {
  name: string;
  markdown: string;
  options: RenderOptions;
  /** Exact HTML with `suppressRemoteImages: true` merged into `options`. */
  html: string;
  /**
   * Suppression itself never flags unsafe content; the existing URL policy still flags a
   * protocol-relative definition, which stays in the tree for links that share it.
   */
  hadUnsafeContent?: true;
}

const REMOTE_HOST = 'remote.invalid';

export const REMOTE_IMAGE_FIXTURES: readonly RemoteImageFixture[] = [
  {
    name: 'inline HTTPS image becomes escaped alt text',
    markdown: `![a <b> & c](https://${REMOTE_HOST}/i.png "title")`,
    options: {},
    html: '<p>a &lt;b> &amp; c</p>',
  },
  {
    name: 'inline HTTP image with an upper-case scheme',
    markdown: `![alt](HTTP://${REMOTE_HOST}/i.png)`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'protocol-relative image',
    markdown: `![alt](//${REMOTE_HOST}/i.png)`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'protocol-relative image spelled with a backslash',
    markdown: `![alt](/\\${REMOTE_HOST}/i.png)`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'full reference image',
    markdown: `![alt][r]\n\n[r]: https://${REMOTE_HOST}/i.png`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'collapsed reference image',
    markdown: `![alt][]\n\n[alt]: https://${REMOTE_HOST}/i.png`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'shortcut reference image',
    markdown: `![alt]\n\n[alt]: https://${REMOTE_HOST}/i.png`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'reference image with a protocol-relative definition',
    markdown: `![alt][r]\n\n[r]: //${REMOTE_HOST}/i.png`,
    options: {},
    html: '<p>alt</p>',
    hadUnsafeContent: true,
  },
  {
    name: 'the first of duplicate definitions decides (remote first)',
    markdown: `![alt][r]\n\n[r]: https://${REMOTE_HOST}/i.png\n[r]: ./i.png`,
    options: {},
    html: '<p>alt</p>',
  },
  {
    name: 'the first of duplicate definitions decides (relative first)',
    markdown: `![alt][r]\n\n[r]: ./i.png\n[r]: https://${REMOTE_HOST}/i.png`,
    options: {},
    html: '<p><img src="./i.png" alt="alt"></p>',
  },
  {
    name: 'empty alt text leaves nothing',
    markdown: `![](https://${REMOTE_HOST}/i.png)`,
    options: {},
    html: '<p></p>',
  },
  {
    name: 'linked remote image keeps the link and drops the image',
    markdown: `[![alt](https://${REMOTE_HOST}/i.png)](https://example.com/)`,
    options: {},
    html: '<p><a href="https://example.com/">alt</a></p>',
  },
  {
    name: 'relative images still render',
    markdown: '![one](./i.png) ![two](/i.png)',
    options: {},
    html: '<p><img src="./i.png" alt="one"> <img src="/i.png" alt="two"></p>',
  },
  {
    name: 'data images admitted by allowDataImages still render',
    markdown: '![alt](data:image/png;base64,abc)',
    options: { allowDataImages: true },
    html: '<p><img src="data:image/png;base64,abc" alt="alt"></p>',
  },
  {
    name: 'links and a definition shared with a link are unaffected',
    markdown: `[text][r] ![alt][r]\n\n[r]: https://${REMOTE_HOST}/`,
    options: {},
    html: `<p><a href="https://${REMOTE_HOST}/">text</a> alt</p>`,
  },
  {
    name: 'an undefined reference stays literal',
    markdown: '![alt][missing]',
    options: {},
    html: '<p>![alt][missing]</p>',
  },
];

/** A math-bearing input, so the math processor path is covered too. */
export const REMOTE_IMAGE_MATH_MARKDOWN = `$x^2$ ![alt](https://${REMOTE_HOST}/i.png)`;

export { REMOTE_HOST };
