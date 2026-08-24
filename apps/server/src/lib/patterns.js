/**
 * Glob matching for `hiddenFilePatterns`.
 *
 * Only `*` and `?` are supported, matched against a single filename. That is
 * what the config documents (`*.tmp`, `Thumbs.db`), and a full glob engine
 * would invite patterns like `**\/secret` that imply a path semantics this
 * setting does not have.
 */

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

/** Escape everything regex-special except the two wildcards we honour. */
function toRegExp(pattern) {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/[*?]/g, (m) =>
    m === '*' ? '.*' : '.',
  );
  return new RegExp(`^${source}$`, CASE_INSENSITIVE ? 'i' : '');
}

/** Patterns rarely change, and a listing runs them against every filename. */
const cache = new Map();

function compile(patterns) {
  const key = patterns.join('\u0000');
  let compiled = cache.get(key);
  if (!compiled) {
    compiled = patterns.map(toRegExp);
    // Bounded: the set only changes when the config file does.
    if (cache.size > 32) cache.clear();
    cache.set(key, compiled);
  }
  return compiled;
}

/**
 * @param {string} name a single filename, never a path
 * @param {string[]} patterns
 */
export function matchesAnyPattern(name, patterns) {
  if (!patterns?.length) return false;
  return compile(patterns).some((re) => re.test(name));
}

/**
 * Would this entry be hidden from a default listing?
 * Dotfiles are hidden by convention; the configured patterns add to that.
 */
export function isHiddenName(name, patterns) {
  return name.startsWith('.') || matchesAnyPattern(name, patterns);
}
