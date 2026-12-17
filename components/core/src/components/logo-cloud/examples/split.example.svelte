<script lang="ts" module>
  export const title = 'Split with a pitch';
  export const description =
    'The caption, a title, a description and an action at the inline start, and the logos in a two-column grid at the inline end; below 48rem of width they stack.';
</script>

<script lang="ts">
  import { Button, LogoCloud, Section } from '@lostgradient/cinder';

  // Invented wordmarks as SVG data URIs, so the example needs no image files.
  const faces = [
    "font-family='Georgia,serif' font-weight='700'",
    "font-family='Helvetica,Arial,sans-serif' font-weight='800' letter-spacing='2'",
    "font-family='Georgia,serif' font-style='italic' font-weight='600'",
    "font-family='Menlo,monospace' font-weight='700'",
  ];
  const logos = ['Quillmark', 'Harborline', 'Fernwood', 'Brightloop', 'Tallyhouse', 'Mossgate'].map(
    (name, index) => {
      const width = name.length * 17 + 12;
      const markup = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='40' viewBox='0 0 ${width} 40'><text x='${width / 2}' y='28' text-anchor='middle' font-size='24' fill='#5f6a7d' ${faces[index % faces.length]}>${name}</text></svg>`;
      return {
        id: name.toLowerCase(),
        src: `data:image/svg+xml,${encodeURIComponent(markup)}`,
        alt: name,
        width,
        height: 40,
      };
    },
  );
</script>

<LogoCloud layout="split" caption="Trusted by teams at" {logos}>
  <Section
    size="display"
    title="The teams that ship on Friday use Acme"
    description="From two-person studios to platform teams of two hundred, they take back a bad release in one click."
  >
    <Button variant="primary">Read their stories</Button>
  </Section>
</LogoCloud>
