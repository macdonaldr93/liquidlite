/** Default limits on a template's parsing and rendering. */
export const limits = {
  /** Block nesting when parsing; data nesting when printing or comparing. */
  depth: 100,
  /** The length of any one value created, the output included. */
  length: 10_000_000,
};
