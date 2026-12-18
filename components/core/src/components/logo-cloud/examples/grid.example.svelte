<script lang="ts" module>
  export const title = 'Grid';
  export const description =
    'Equal cells on a faint inset surface, like a tiled wall; four columns on a wide container, fewer on a narrow one. Linked logos are named by the company.';
</script>

<script lang="ts">
  import { LogoCloud } from '@lostgradient/cinder';

  // Invented wordmarks as SVG data URIs, so the example needs no image files.
  const faces = [
    "font-family='Georgia,serif' font-weight='700'",
    "font-family='Helvetica,Arial,sans-serif' font-weight='800' letter-spacing='2'",
    "font-family='Georgia,serif' font-style='italic' font-weight='600'",
    "font-family='Menlo,monospace' font-weight='700'",
  ];
  const logos = [
    'Quillmark',
    'Harborline',
    'Fernwood',
    'Brightloop',
    'Tallyhouse',
    'Mossgate',
    'Pinecrest',
    'Oakhaven',
  ].map((name, index) => {
    const width = name.length * 17 + 12;
    const markup = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='40' viewBox='0 0 ${width} 40'><text x='${width / 2}' y='28' text-anchor='middle' font-size='24' fill='#7d8698' ${faces[index % faces.length]}>${name}</text></svg>`;
    return {
      id: name.toLowerCase(),
      src: `data:image/svg+xml,${encodeURIComponent(markup)}`,
      alt: name,
      width,
      height: 40,
      // The first three link to a case study.
      ...(index < 3 ? { href: `#${name.toLowerCase()}` } : {}),
    };
  });
</script>

<LogoCloud layout="grid" caption="Customers who ship with us" {logos} />
