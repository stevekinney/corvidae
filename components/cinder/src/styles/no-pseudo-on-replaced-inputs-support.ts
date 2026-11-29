/** A compound selector on a replaced control (by element or by its Cinder class) with a pseudo-element. */
export const PSEUDO_ON_REPLACED =
  /(?:^|[\s>+~,(])(?:input|select|textarea|\.cinder-(?:checkbox|radio|input|select|textarea))(?![\w-])[^\s>+~,{]*::?(?:before|after)\b/gm;
