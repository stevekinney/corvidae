import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** The person a testimonial quotes. */
export type TestimonialAuthor = {
  /** The person's name. It is shown beside the quote and gives the avatar its initials. */
  name: string;
  /** The person's role and company, such as "Head of Platform, Acme". */
  role?: string;
  /** A photo of the person. Without one, the avatar shows the name's initials. */
  avatarSrc?: string;
};

/** How large the quote is set: `default` for a card among several, `featured` for a lone or lead testimonial. */
export type TestimonialSize = 'default' | 'featured';

/** Where the testimonial's content sits: at the inline start, or centred. */
export type TestimonialAlign = 'start' | 'center';

/** The surface a testimonial draws: none, or a bordered, raised card. */
export type TestimonialSurface = 'none' | 'card';

/** Props for the Testimonial component. */
export type TestimonialProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-testimonial`. */
  class?: string;
  /** The customer's words, without quotation marks: the component draws them. */
  quote: string;
  /** The person who said it. */
  author: TestimonialAuthor;
  /** The customer company's mark, shown above the quote. Give any image inside it an `alt`. */
  logo?: Snippet;
  /** A star rating from 0 to 5, shown read-only above the quote with a text equivalent for assistive technology. */
  rating?: number;
  /**
   * How large the quote is set. `featured` suits one centred testimonial or the lead card in a grid.
   * @default "default"
   */
  size?: TestimonialSize;
  /**
   * Where the content sits.
   * @default "start"
   */
  align?: TestimonialAlign;
  /**
   * The surface the testimonial draws. `card` is a bordered, raised surface for a grid of them.
   * @default "none"
   */
  surface?: TestimonialSurface;
};
