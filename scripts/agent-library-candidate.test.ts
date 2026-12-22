import { describe, expect, test } from 'bun:test';

import { holdsSecret, sourceShaOf } from './agent-library-candidate.ts';

const head = 'a'.repeat(40);

// Built at run time, so no committed file holds a value a secret scan reports.
const filler = 'a1B2c3D4'.repeat(8);
const planted: Record<string, string> = {
  'an sk- API key': `sk-${filler.slice(0, 32)}`,
  'a bearer value': `Bearer ${filler.slice(0, 32)}`,
  'a private key': ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
  'a GitHub token': `ghp_${filler.slice(0, 36)}`,
  'a fine-grained GitHub token': `github_pat_${filler.slice(0, 40)}`,
  'an AWS access key': `AKIA${'Q7RS'.repeat(4)}`,
  'a JSON Web Token': [`eyJ${filler.slice(0, 20)}`, `eyJ${filler.slice(0, 30)}`, filler].join('.'),
  'a Google API key': `AIza${filler.slice(0, 35)}`,
  'an npm token': `npm_${filler.slice(0, 36)}`,
  'a Slack token': ['xoxb', '1234567890', filler.slice(0, 24)].join('-'),
  'a Slack webhook': `https://hooks.slack.com/services/${filler.slice(0, 44)}`,
  'a generic API key': ['const apiKey = ', ['q9Zr4Lm2Xv', '7Bn5Kd8Pw3'].join(''), ';'].join("'"),
};

describe('the secret shapes an archive is scanned for (COR-3240)', () => {
  for (const [kind, value] of Object.entries(planted)) {
    test(`include ${kind}`, () => {
      expect(holdsSecret(`// ${value}\n`)).toBe(true);
    });
  }

  test('leave a prefix, a name and a readable phrase alone', () => {
    for (const source of [
      "if (value.startsWith('sk-')) return;",
      "const header = 'Bearer ' + token;",
      "const tokenEndpoint = 'https://auth.example.com/oauth/token';",
      "const apiKey = 'your-api-key-goes-here';",
      "const secret = 'outbound-credentials';",
    ]) {
      expect(holdsSecret(source), source).toBe(false);
    }
  });
});

describe('the source SHA of a local candidate (COR-3240)', () => {
  test('is the commit of a clean tree', () => {
    expect(sourceShaOf(head + '\n', '')).toBe(head);
  });

  test('is refused for a tree with any change, untracked files included', () => {
    for (const status of [' M packages/model-connections/src/index.ts\n', '?? untracked.txt\n']) {
      expect(() => sourceShaOf(head, status)).toThrow('The tree is dirty');
      expect(() => sourceShaOf(head, status)).toThrow(status.trimEnd());
    }
  });
});
