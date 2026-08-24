import { ErrorCode } from '@landrop/shared';
import { LandropError } from './errors.js';

/**
 * Validate a query string or body against a shared Zod schema.
 *
 * The schemas are `.strict()`, so an unrecognised parameter is an error rather
 * than being quietly dropped. All three clients are ours, and a typo'd
 * `showHidden` that silently does nothing is far more expensive to find than a
 * 400 that names the offending key.
 *
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} input
 * @returns {T}
 */
export function parse(schema, input) {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;

  const issues = result.error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
  const summary = issues.map((i) => `${i.field}: ${i.message}`).join('; ');
  throw new LandropError(ErrorCode.BAD_REQUEST, summary, issues);
}
