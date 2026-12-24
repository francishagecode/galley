/**
 * A failed Git operation. `code` says what kind, for the UI to offer a way on;
 * `detail` is Git's own output.
 */
export class GitError extends Error {
  constructor(code, message, info = {}) {
    super(message);
    this.code = code;
    Object.assign(this, info);
  }
}
