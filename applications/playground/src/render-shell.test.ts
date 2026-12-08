import { describe, expect, it } from 'bun:test';

import {
  documentationJsonLd,
  documentationMetadataTags,
  documentationPageMetadata,
  jsonForScriptTag,
} from './render-shell.ts';

describe('jsonForScriptTag', () => {
  it('escapes < and > so a `</script>` substring cannot close the tag', () => {
    const escaped = jsonForScriptTag({ component: '</script><img src=x>' });
    expect(escaped).not.toContain('</script>');
    expect(escaped).not.toContain('<img');
    expect(escaped).toContain('\\u003c');
  });

  it('escapes ampersand so HTML-encoded sequences in values stay literal', () => {
    const escaped = jsonForScriptTag({ component: 'a&b' });
    expect(escaped).not.toContain('&');
    expect(escaped).toContain('\\u0026');
  });

  it('escapes U+2028 (LINE SEPARATOR)', () => {
    const dangerous = `line${String.fromCharCode(0x2028)}separator`;
    const escaped = jsonForScriptTag({ component: dangerous });
    expect(escaped).not.toContain(String.fromCharCode(0x2028));
    expect(escaped).toContain('\\u2028');
  });

  it('escapes U+2029 (PARAGRAPH SEPARATOR)', () => {
    const dangerous = `para${String.fromCharCode(0x2029)}separator`;
    const escaped = jsonForScriptTag({ component: dangerous });
    expect(escaped).not.toContain(String.fromCharCode(0x2029));
    expect(escaped).toContain('\\u2029');
  });

  it('produces valid JSON that round-trips through JSON.parse', () => {
    const payload = { component: 'button', components: ['button', 'avatar', '<x>'] };
    const escaped = jsonForScriptTag(payload);
    const parsed = JSON.parse(escaped) as typeof payload;
    expect(parsed).toEqual(payload);
  });
});

describe('documentation structured data', () => {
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
