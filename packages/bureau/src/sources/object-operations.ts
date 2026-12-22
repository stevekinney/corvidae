/** Where an S3 definition source keeps its objects. */
export interface ObjectLocation {
  /** Name of the bucket. */
  readonly bucket: string;
  /** Prefix under which source objects live. */
  readonly prefix: string;
}
