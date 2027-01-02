<script lang="ts">
  import { default as ImageCompare } from '@lostgradient/image-compare/components/image-compare/index.ts';

  /**
   * A checkout-form capture like the Readyset board's: round 3 adds an error line under the card
   * number and card marks in the field. The capture is taller than a pane, so the panes scroll.
   */
  function capture(round: 2 | 3, height: number): string {
    const shift = round === 3 ? 20 : 0;
    const marks =
      round === 3
        ? `<rect x='396' y='71' width='24' height='15' rx='3' fill='#1a1f71'/><rect x='424' y='71' width='24' height='15' rx='3' fill='#eb001b'/>`
        : '';
    const error =
      round === 3
        ? `<text x='24' y='118' font-family='sans-serif' font-size='12' fill='#dc2626'>Your card number is incomplete.</text>`
        : '';
    const rows = Array.from(
      { length: Math.max(0, Math.floor((height - 260) / 48)) },
      (_, index) =>
        `<rect x='24' y='${260 + shift + index * 48}' width='432' height='32' rx='6' fill='none' stroke='#d5d9e0'/>`,
    ).join('');
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' width='480' height='${height}'>` +
      `<rect width='480' height='${height}' fill='#ffffff'/>` +
      `<text x='24' y='36' font-family='sans-serif' font-size='12' font-weight='600' fill='#12181f'>Card number</text>` +
      `<rect x='24' y='60' width='432' height='38' rx='6' fill='none' stroke='#d5d9e0'/>` +
      `<text x='36' y='84' font-family='sans-serif' font-size='13' fill='#9aa1ad'>1234 1234 1234 1234</text>` +
      marks +
      error +
      `<rect x='24' y='${120 + shift}' width='16' height='16' rx='4' fill='#1b2433'/>` +
      `<text x='48' y='${133 + shift}' font-family='sans-serif' font-size='13' fill='#374151'>Save this card for next time</text>` +
      `<rect x='24' y='${160 + shift}' width='432' height='42' rx='4' fill='#1b2433'/>` +
      `<text x='240' y='${186 + shift}' text-anchor='middle' font-family='sans-serif' font-size='13' font-weight='600' fill='#ffffff'>Pay $48.00</text>` +
      rows +
      `</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  let position = $state(0.5);
  let offset = $state({ x: 0, y: 0 });
</script>

<!-- The wipe comes first so its frame, handle and slider are in the first viewport on a phone. -->
<div class="cases">
  <div data-testid="image-compare-wipe" data-position={position}>
    <ImageCompare
      mode="wipe"
      bind:position
      bind:offset
      before={{ src: capture(2, 240), alt: 'Checkout form, round 2', label: 'Round 2' }}
      after={{ src: capture(3, 240), alt: 'Checkout form, round 3', label: 'Round 3' }}
    />
  </div>
  <div data-testid="image-compare-side-by-side">
    <ImageCompare
      before={{
        src: capture(2, 900),
        alt: 'Checkout form, round 2',
        label: 'Round 2',
        caption: 'previous version',
      }}
      after={{
        src: capture(3, 900),
        alt: 'Checkout form, round 3',
        label: 'Round 3',
        caption: 'this round',
      }}
    />
  </div>
  <div data-testid="image-compare-difference">
    <ImageCompare
      mode="difference"
      offset={{ x: 4, y: -2 }}
      before={{ src: capture(2, 300), alt: 'Checkout form, round 2', label: 'Round 2' }}
      after={{ src: capture(3, 240), alt: 'Checkout form, round 3', label: 'Round 3' }}
    />
  </div>
</div>

<style>
  .cases {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-8);
  }
</style>
