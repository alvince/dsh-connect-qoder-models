/**
 * Error helpers for the Qoder adapter. The attached `failure` snapshot is
 * consumed by the DeepSeek Harness LLM boundary when an adapter throws.
 */

/**
 * Create an Error carrying a stable Harness failure code.
 * @param {string} message - Human-readable failure description.
 * @param {string} code - Stable machine-readable failure code.
 * @param {ErrorOptions} [options] - Optional cause.
 * @returns {Error} Error with own `code` and `failure` data properties.
 */
export function qoderError(message, code, options = {}) {
  const error = options.cause === undefined
    ? new Error(message)
    : new Error(message, { cause: options.cause })
  Object.defineProperty(error, 'code', {
    value: code,
    enumerable: true,
    configurable: true,
  })
  Object.defineProperty(error, 'failure', {
    value: Object.freeze({ message, code }),
    enumerable: true,
    configurable: true,
  })
  return error
}

/**
 * Read a safe message from an unknown thrown value.
 * @param {unknown} error - Thrown value.
 * @returns {string} Error message or string form.
 */
export function errorMessage(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'Unknown error'
  }
}

/**
 * Trim an upstream diagnostic and remove common credential-looking values.
 * @param {string} text - Raw diagnostic text.
 * @param {number} [limit] - Maximum retained characters.
 * @returns {string} Sanitized diagnostic text.
 */
export function cleanDiagnostic(text, limit = 2000) {
  const redacted = String(text)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(token|secret|password|api[_-]?key)\b(\s*[:=]\s*)[^\s,;]+/gi, '$1$2[redacted]')
    .trim()
  return redacted.length > limit ? `${redacted.slice(0, limit)}...` : redacted
}
