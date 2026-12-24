/** Thrown when a network is described in a way that cannot be right, such as a line with no length. */
export class NetworkError extends Error {
  override readonly name = "NetworkError";
}
