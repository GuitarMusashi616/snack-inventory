// Errors the caller can act on. `code` is stale, not_found or invalid; the message is safe to show.
export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

export const invalid = message => new StoreError('invalid', message);
export const notFound = message => new StoreError('not_found', message);
export const stale = () => new StoreError('stale', 'Something changed since you last looked. Check again, then retry.');
