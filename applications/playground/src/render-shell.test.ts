import { describe, expect, it } from 'bun:test';

import {
  documentationJsonLd,
  documentationMetadataTags,
  documentationPageMetadata,
} from './render-shell.ts';

describe('documentation structured data', () => {
  it('round-trips structured data without adding HTML or literal separators to the script', () => {
    const description = `</script><img src=x> & ${String.fromCodePoint(0x2028, 0x2029)}`;
    const metadata = { ...documentationPageMetadata('button'), description };
    const html = documentationJsonLd(metadata, 'https://cinder.website');
    let data = '';
    const script = new HTMLRewriter().on('script', {
      text(chunk) {
        data += chunk.text;
      },
    });
    script.transform(html);
    expect(html).not.toContain('<img');
    expect(html).not.toContain(String.fromCodePoint(0x2028, 0x2029));
    const parsed = JSON.parse(data) as { '@graph': { description?: string }[] };
    expect(parsed['@graph'][0]?.description).toBe(description);
  });

  it('keeps the component canonical path, social tags, and JSON-LD on one route definition', () => {
    const metadata = documentationPageMetadata('button');
    const tags = documentationMetadataTags(metadata, 'https://cinder.website');
    const jsonLd = documentationJsonLd(metadata, 'https://cinder.website');

    expect(metadata.canonicalPath).toBe('/page/button');
    expect(tags).toContain('https://cinder.website/page/button');
    expect(tags).toContain('https://cinder.website/social.png');
    expect(jsonLd).toContain('"TechArticle"');
    expect(jsonLd).toContain('"BreadcrumbList"');
    expect(jsonLd).toContain('https://cinder.website/page/button');
  });

  it('emits a website and software application graph for the landing route', () => {
    const jsonLd = documentationJsonLd(documentationPageMetadata(null), 'https://cinder.website');
    expect(jsonLd).toContain('"WebSite"');
    expect(jsonLd).toContain('"SoftwareApplication"');
    expect(jsonLd).toContain('https://cinder.website/social.png');
  });
});
