import { parse } from 'postcss';
import selectorParser from 'postcss-selector-parser';

/**
 * The one ancestor allowed to re-face a Button: PageHeader's hero band on its `accent` and `night`
 * tones (COR-2320 AC10). Those tones are dark surface bands the header owns, not status tones, and
 * a primary Button in the page's indigo would vanish on an indigo band, so the hero provides a
 * white primary and a translucent secondary. The match is exact, whitespace aside, and only in
 * PageHeader's stylesheet; any other tone, variant, severity, status or state ancestor still fails.
 */
const HERO_BAND_EXCEPTION = {
  file: 'components/page-header/page-header.css',
  ancestors: new Set([
    ":is(.cinder-page-header[data-cinder-tone='accent'],.cinder-page-header[data-cinder-tone='night'])",
  ]),
};

/** Every selector in `css` that styles a `.cinder-button` beneath a tone-like ancestor. */
export function retoningSelectors(file: string, css: string): string[] {
  const offenders: string[] = [];
  parse(css).walkRules((rule) => {
    selectorParser((selectors) => {
      selectors.each((selector) => {
        const compounds: string[] = [''];
        selector.each((node) => {
          if (node.type === 'combinator') compounds.push('');
          else compounds[compounds.length - 1] += node.toString();
        });
        const buttonIndex = compounds.findIndex((compound) =>
          /\.cinder-button(?![\w-])/.test(compound),
        );
        if (buttonIndex <= 0) return;
        const ancestors = compounds.slice(0, buttonIndex).join(' ');
        if (!/\[data-cinder-(?:tone|variant|severity|status|state)\b/.test(ancestors)) return;
        const excepted =
          file === HERO_BAND_EXCEPTION.file &&
          HERO_BAND_EXCEPTION.ancestors.has(ancestors.replace(/\s+/g, ''));
        if (!excepted) offenders.push(`${file}: ${selector.toString().trim()}`);
      });
    }).processSync(rule.selector);
  });
  return offenders;
}
