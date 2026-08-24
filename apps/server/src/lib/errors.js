import { ERROR_STATUS, ErrorCode } from '@landrop/shared';

/**
 * The only error type routes are allowed to surface to a client.
 * Anything else becomes a 500 INTERNAL with the detail logged, not returned.
 */
export class LandropError extends Error {
  /**
   * @param {import('@landrop/shared').ErrorCode} code
   * @param {string} message  User-facing. Names the thing and the reason.
   * @param {unknown} [detail] Diagnostic payload. Never contains absolute host paths.
   */
  constructor(code, message, detail) {
    super(message);
    this.name = 'LandropError';
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 500;
    if (detail !== undefined) this.detail = detail;
    Error.captureStackTrace?.(this, LandropError);
  }

  /** Serialises to the API's `{ ok: false, error }` envelope. */
  toResponse() {
    return {
      ok: /** @type {const} */ (false),
      error: {
        code: this.code,
        message: this.message,
        ...(this.detail !== undefined ? { detail: this.detail } : {}),
      },
    };
  }
}

export const invalidPath = (message, detail) =>
  new LandropError(ErrorCode.INVALID_PATH, message, detail);

export const pathEscape = (message, detail) =>
  new LandropError(ErrorCode.PATH_ESCAPE, message, detail);

export const configInvalid = (message, detail) =>
  new LandropError(ErrorCode.CONFIG_INVALID, message, detail);

export const isLandropError = (err) => err instanceof LandropError;
