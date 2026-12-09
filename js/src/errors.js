/**
 * Turns an error the host sent into the exception the Prompt API specifies.
 * @param {{ name: string, message: string, requested?: number, quota?: number }} error
 */
export function exception({ name, message, requested, quota }) {
  if (name !== 'QuotaExceededError') return new DOMException(message, name);
  if (requested !== undefined) return quotaExceeded(requested, quota);
  return typeof QuotaExceededError === 'function'
    ? new QuotaExceededError(message)
    : new DOMException(message, name);
}

/**
 * @param {number} requested
 * @param {number} quota
 */
export function quotaExceeded(requested, quota) {
  const message = `The input needs ${requested} tokens, but the context window holds ${quota}.`;
  if (typeof QuotaExceededError === 'function') {
    return new QuotaExceededError(message, { requested, quota });
  }
  return Object.defineProperties(
    new DOMException(message, 'QuotaExceededError'),
    { requested: { value: requested }, quota: { value: quota } }
  );
}
