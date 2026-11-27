/** A frame that does not follow the format: truncated, out of range, wrong version, trailing bytes. */
export class CodecError extends Error {
  override name = "CodecError";
}
