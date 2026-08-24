/**
 * A CommonMark-plus-GFM subset, rendered to HTML (§6: Markdown previews with a
 * rendered/source toggle).
 *
 * Hand-rolled rather than pulled off npm for one reason: the output goes
 * through `dangerouslySetInnerHTML`, so safety has to be structural rather than
 * a sanitiser bolted on afterwards. Every run of author text is escaped before
 * it is emitted, raw HTML in the document is never passed through — it renders
 * as the characters that were typed — and every URL is screened by `safeUrl`
 * before it reaches an `href` or `src`. The only markup that reaches the DOM is
 * generated below, from a closed tag set.
 *
 * Deliberately absent: reference links, footnotes, HTML blocks, and nested
 * blockquote lazy continuation past one level. A file manager's preview pane
 * does not need them, and each one is a place for the escaping to leak.
 */

export interface MarkdownOptions {
  /**
   * Resolves a document-relative link target to a URL. Returning null leaves
   * the link inert, which is what should happen when the target cannot be
   * reached from where the document is being read.
   */
  resolveLink?(target: string): string | null;
  /** The same, for image sources. Falls back to `resolveLink`. */
  resolveImage?(target: string): string | null;
}

/* ------------------------------------------------------------------ *
 * Escaping and URL screening
 * ------------------------------------------------------------------ */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] as string);
}

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Returns a URL safe to put in an href/src, or null.
 *
 * Absolute URLs must carry a scheme we trust — `javascript:` and `data:` are
 * the reason this function exists. Protocol-relative URLs are rejected too:
 * in a LAN-first app an unannounced fetch to an outside host is exactly the
 * thing not to do. Anything relative is handed to the caller, which knows how
 * to turn a path into a URL of its own.
 */
export function safeUrl(
  raw: string,
  resolve?: (target: string) => string | null,
): string | null {
  const target = raw.trim();
  if (target === '') return null;
  if (target.startsWith('#')) return target;
  if (target.startsWith('//')) return null;

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(target);
  if (scheme) return SAFE_SCHEMES.has(`${scheme[1]?.toLowerCase()}:`) ? target : null;

  return resolve ? resolve(target) : target;
}

/** True for a URL that leaves the app, so it can be given rel/target. */
function isExternal(url: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url);
}

/* ------------------------------------------------------------------ *
 * Inline
 * ------------------------------------------------------------------ */

/**
 * Inline rendering runs in three passes so that emphasis can be matched with
 * regular expressions without ever seeing the inside of a code span or a URL.
 *
 *   1. Scan out the constructs that swallow their contents — escapes, code
 *      spans, links, images, autolinks — replacing each with a NUL-delimited
 *      placeholder and stashing its finished HTML.
 *   2. Escape everything that is left. After this point the string holds no
 *      markup except the placeholders.
 *   3. Apply emphasis, which can now only match author text.
 */
function renderInline(source: string, options: MarkdownOptions): string {
  const parts: string[] = [];
  const hold = (html: string): string => {
    parts.push(html);
    return `\u0000${parts.length - 1}\u0000`;
  };

  let out = '';
  let i = 0;

  while (i < source.length) {
    const char = source[i] as string;

    // Backslash escape — the escaped character is literal, and holding it
    // keeps it out of the emphasis pass.
    if (char === '\\' && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!>~|"']/.test(source[i + 1] as string)) {
      out += hold(escapeHtml(source[i + 1] as string));
      i += 2;
      continue;
    }

    if (char === '`') {
      const run = /^`+/.exec(source.slice(i))?.[0] as string;
      const close = source.indexOf(run, i + run.length);
      const isFence = close !== -1 && source[close + run.length] !== '`';
      if (isFence) {
        let code = source.slice(i + run.length, close);
        // CommonMark: one space is stripped from each end when both are there.
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1);
        }
        out += hold(`<code>${escapeHtml(code)}</code>`);
        i = close + run.length;
        continue;
      }
    }

    if (char === '!' && source[i + 1] === '[') {
      const image = parseLink(source, i + 1);
      if (image) {
        const resolver = options.resolveImage ?? options.resolveLink;
        const url = safeUrl(image.target, resolver);
        const alt = escapeHtml(stripMarkup(image.text));
        const title = image.title ? ` title="${escapeHtml(image.title)}"` : '';
        out += hold(
          url
            ? `<img src="${escapeHtml(url)}" alt="${alt}"${title} loading="lazy" />`
            : `<span class="md-missing">${alt}</span>`,
        );
        i = image.end;
        continue;
      }
    }

    if (char === '[') {
      const link = parseLink(source, i);
      if (link) {
        const url = safeUrl(link.target, options.resolveLink);
        const inner = renderInline(link.text, options);
        const title = link.title ? ` title="${escapeHtml(link.title)}"` : '';
        out += hold(
          url
            ? `<a href="${escapeHtml(url)}"${title}${
                isExternal(url) ? ' target="_blank" rel="noreferrer noopener"' : ''
              }>${inner}</a>`
            : inner,
        );
        i = link.end;
        continue;
      }
    }

    if (char === '<') {
      const autolink = /^<((?:https?|mailto|tel):[^\s<>]+)>/.exec(source.slice(i));
      if (autolink) {
        const url = safeUrl(autolink[1] as string);
        if (url) {
          out += hold(
            `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(
              autolink[1] as string,
            )}</a>`,
          );
          i += autolink[0].length;
          continue;
        }
      }
    }

    // GFM bare autolink. The preceding character must not be word-ish, or
    // "see https://x" would match inside a longer token.
    if (char === 'h' && (i === 0 || !/[\w/]/.test(source[i - 1] as string))) {
      const bare = /^https?:\/\/[^\s<]*[^\s<!,.:;"')\]]/.exec(source.slice(i));
      if (bare) {
        const url = bare[0];
        out += hold(
          `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(
            url,
          )}</a>`,
        );
        i += url.length;
        continue;
      }
    }

    out += char;
    i += 1;
  }

  out = escapeHtml(out);

  // Hard break: two trailing spaces, or a trailing backslash, before a newline.
  out = out.replace(/(?: {2,}|\\)\n/g, '<br />\n');

  out = out
    .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w\\])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?=\S)([\s\S]*?\S?)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w\\])_(?=\S)([\s\S]*?\S?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');

  return out.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => parts[Number(index)] as string);
}

/** Alt text and headings ids want the words, not the markup. */
function stripMarkup(text: string): string {
  return text.replace(/[*_`~]/g, '');
}

interface ParsedLink {
  text: string;
  target: string;
  title: string | null;
  /** Index just past the closing paren. */
  end: number;
}

/**
 * Parses `[text](target "title")` starting at the `[`.
 *
 * Both halves are bracket-counted rather than regex-matched, because link text
 * routinely contains brackets and targets routinely contain parens.
 */
function parseLink(source: string, start: number): ParsedLink | null {
  let depth = 0;
  let i = start;
  for (; i < source.length; i += 1) {
    const char = source[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || source[i + 1] !== '(') return null;

  const text = source.slice(start + 1, i);
  let j = i + 2;
  let parens = 1;
  for (; j < source.length; j += 1) {
    const char = source[j];
    if (char === '\\') {
      j += 1;
      continue;
    }
    if (char === '(') parens += 1;
    else if (char === ')') {
      parens -= 1;
      if (parens === 0) break;
    }
  }
  if (parens !== 0) return null;

  const inside = source.slice(i + 2, j).trim();
  const titled = /^(\S*)\s+["'(](.*)["')]$/.exec(inside);
  return {
    text,
    target: titled ? (titled[1] as string) : inside,
    title: titled ? (titled[2] as string) : null,
    end: j + 1,
  };
}

/* ------------------------------------------------------------------ *
 * Blocks
 * ------------------------------------------------------------------ */

const BLANK = /^\s*$/;
const ATX = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`]*?)\s*$/;
const RULE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(\s+|$)/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;
const INDENTED_CODE = /^(?: {4}|\t)/;

interface BlockOptions extends MarkdownOptions {
  /** Tight list items hold a single paragraph, which is emitted unwrapped. */
  bareParagraphs?: boolean;
}

function renderBlocks(lines: string[], options: BlockOptions): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] as string;

    if (BLANK.test(line)) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, marker, info] = fence as unknown as [string, string, string, string];
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i] as string;
        const closing = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
        if (closing.test(current)) {
          i += 1;
          break;
        }
        body.push(current.startsWith(indent) ? current.slice(indent.length) : current);
        i += 1;
      }
      const language = info.split(/\s+/)[0] ?? '';
      const classes = language ? ` class="language-${escapeHtml(language.toLowerCase())}"` : '';
      out.push(`<pre><code${classes}>${escapeHtml(body.join('\n'))}\n</code></pre>`);
      continue;
    }

    if (RULE.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    const heading = ATX.exec(line);
    if (heading) {
      const level = (heading[1] as string).length;
      const text = heading[2] ?? '';
      out.push(
        `<h${level} id="${escapeHtml(slug(text))}">${renderInline(text, options)}</h${level}>`,
      );
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && !BLANK.test(lines[i] as string)) {
        const current = lines[i] as string;
        // Lazy continuation: a plain line after a quoted one stays inside.
        if (!QUOTE.test(current) && (ITEM.test(current) || ATX.test(current) || RULE.test(current))) {
          break;
        }
        body.push(current.replace(QUOTE, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderBlocks(body, { ...options, bareParagraphs: false })}</blockquote>`);
      continue;
    }

    const table = parseTable(lines, i, options);
    if (table) {
      out.push(table.html);
      i = table.end;
      continue;
    }

    if (ITEM.test(line)) {
      const list = parseList(lines, i, options);
      out.push(list.html);
      i = list.end;
      continue;
    }

    if (INDENTED_CODE.test(line)) {
      const body: string[] = [];
      while (
        i < lines.length &&
        (INDENTED_CODE.test(lines[i] as string) || BLANK.test(lines[i] as string))
      ) {
        // A trailing run of blanks belongs to whatever comes next, not the block.
        if (BLANK.test(lines[i] as string)) {
          const next = lines.slice(i).findIndex((candidate) => !BLANK.test(candidate));
          if (next === -1 || !INDENTED_CODE.test(lines[i + next] as string)) break;
          body.push('');
        } else {
          body.push((lines[i] as string).replace(/^(?: {4}|\t)/, ''));
        }
        i += 1;
      }
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}\n</code></pre>`);
      continue;
    }

    // Paragraph, running until a blank line or the start of another block.
    const paragraph: string[] = [];
    while (i < lines.length && !BLANK.test(lines[i] as string)) {
      const current = lines[i] as string;

      const setext = paragraph.length > 0 && SETEXT.exec(current);
      if (setext) {
        const level = (setext[1] as string).startsWith('=') ? 1 : 2;
        const text = paragraph.join('\n');
        out.push(
          `<h${level} id="${escapeHtml(slug(text))}">${renderInline(text, options)}</h${level}>`,
        );
        paragraph.length = 0;
        i += 1;
        break;
      }

      if (
        paragraph.length > 0 &&
        (FENCE.test(current) ||
          RULE.test(current) ||
          ATX.test(current) ||
          QUOTE.test(current) ||
          ITEM.test(current))
      ) {
        break;
      }

      paragraph.push(current);
      i += 1;
    }

    if (paragraph.length > 0) {
      const html = renderInline(paragraph.join('\n'), options);
      out.push(options.bareParagraphs ? html : `<p>${html}</p>`);
    }
  }

  return out.join('\n');
}

function slug(text: string): string {
  return stripMarkup(text)
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/* ------------------------------------------------------------------ *
 * Lists
 * ------------------------------------------------------------------ */

const TASK = /^\[([ xX])\]\s+/;

function parseList(
  lines: string[],
  start: number,
  options: BlockOptions,
): { html: string; end: number } {
  const first = ITEM.exec(lines[start] as string) as RegExpExecArray;
  const ordered = /\d/.test(first[2] as string);
  const startNumber = ordered ? Number.parseInt(first[2] as string, 10) : 1;

  const items: string[][] = [];
  let loose = false;
  let i = start;
  let sawBlank = false;

  while (i < lines.length) {
    const match = ITEM.exec(lines[i] as string);
    if (!match) break;
    if (/\d/.test(match[2] as string) !== ordered) break;
    // A deeper marker belongs to the item above, which has already consumed it.
    if ((match[1] as string).length > 3) break;

    if (sawBlank && items.length > 0) loose = true;
    sawBlank = false;

    const markerWidth = (match[1] as string).length + (match[2] as string).length + Math.max(1, (match[3] as string).length);
    const body = [(lines[i] as string).slice(Math.min(markerWidth, (lines[i] as string).length))];
    i += 1;

    while (i < lines.length) {
      const current = lines[i] as string;

      if (BLANK.test(current)) {
        // Only keep the blank if the item actually continues past it.
        const next = lines[i + 1];
        const continues =
          next !== undefined &&
          !BLANK.test(next) &&
          (next.startsWith(' '.repeat(markerWidth)) || ITEM.test(next));
        if (!continues) {
          i += 1;
          sawBlank = true;
          break;
        }
        if (!ITEM.test(next)) loose = true;
        else sawBlank = true;
        body.push('');
        i += 1;
        continue;
      }

      if (current.startsWith(' '.repeat(markerWidth))) {
        body.push(current.slice(markerWidth));
        i += 1;
        continue;
      }

      if (ITEM.test(current) || RULE.test(current) || ATX.test(current) || FENCE.test(current)) break;

      // Lazy paragraph continuation.
      body.push(current.trim());
      i += 1;
    }

    items.push(body);
  }

  const rendered = items.map((body) => {
    const task = TASK.exec(body[0] ?? '');
    if (task) {
      const rest = [...body];
      rest[0] = (rest[0] as string).replace(TASK, '');
      const checked = (task[1] as string).toLowerCase() === 'x' ? ' checked' : '';
      return (
        `<li class="md-task"><input type="checkbox" disabled${checked} />` +
        `${renderBlocks(rest, { ...options, bareParagraphs: !loose })}</li>`
      );
    }
    return `<li>${renderBlocks(body, { ...options, bareParagraphs: !loose })}</li>`;
  });

  const tag = ordered ? 'ol' : 'ul';
  const attributes = ordered && startNumber !== 1 ? ` start="${startNumber}"` : '';
  return {
    html: `<${tag}${attributes}>\n${rendered.join('\n')}\n</${tag}>`,
    end: i,
  };
}

/* ------------------------------------------------------------------ *
 * Tables (GFM)
 * ------------------------------------------------------------------ */

const DELIMITER_CELL = /^:?-+:?$/;

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i] as string;
    if (char === '\\' && trimmed[i + 1] === '|') {
      cell += '|';
      i += 1;
      continue;
    }
    if (char === '|') {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function parseTable(
  lines: string[],
  start: number,
  options: MarkdownOptions,
): { html: string; end: number } | null {
  const header = lines[start] as string;
  const delimiter = lines[start + 1];
  if (!header.includes('|') || delimiter === undefined || !delimiter.includes('-')) return null;

  const heads = splitRow(header);
  const rules = splitRow(delimiter);
  if (heads.length !== rules.length || rules.length < 1) return null;
  if (!rules.every((rule) => DELIMITER_CELL.test(rule))) return null;

  const align = rules.map((rule) => {
    if (rule.startsWith(':') && rule.endsWith(':')) return ' style="text-align:center"';
    if (rule.endsWith(':')) return ' style="text-align:right"';
    if (rule.startsWith(':')) return ' style="text-align:left"';
    return '';
  });

  let i = start + 2;
  const body: string[][] = [];
  while (i < lines.length && !BLANK.test(lines[i] as string) && (lines[i] as string).includes('|')) {
    body.push(splitRow(lines[i] as string));
    i += 1;
  }

  const headRow = heads
    .map((cell, index) => `<th${align[index] ?? ''}>${renderInline(cell, options)}</th>`)
    .join('');
  const bodyRows = body
    .map((row) => {
      const cells = heads.map(
        (_head, index) =>
          `<td${align[index] ?? ''}>${renderInline(row[index] ?? '', options)}</td>`,
      );
      return `<tr>${cells.join('')}</tr>`;
    })
    .join('\n');

  return {
    html: `<table><thead><tr>${headRow}</tr></thead><tbody>\n${bodyRows}\n</tbody></table>`,
    end: i,
  };
}

/* ------------------------------------------------------------------ *
 * Relative targets
 * ------------------------------------------------------------------ */

/**
 * Joins a document-relative target onto the folder holding the document.
 *
 * Returns null when the result would climb out of the root. The server refuses
 * that anyway with PATH_ESCAPE, but there is no reason to render a link that is
 * already known to be dead — and doing the arithmetic here means the renderer
 * never emits a URL pointing outside what the reader is allowed to see.
 *
 * Lives here rather than in the view because it is pure, and because it is the
 * half of the feature worth testing.
 */
export function resolveWithin(dir: string, target: string): string | null {
  const [bare] = target.split(/[?#]/);
  if (!bare) return null;

  const base = bare.startsWith('/') ? [] : dir.split('/').filter(Boolean);
  const segments = [...base];
  for (const segment of bare.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join('/') : null;
}

/* ------------------------------------------------------------------ *
 * Entry point
 * ------------------------------------------------------------------ */

export function renderMarkdown(source: string, options: MarkdownOptions = {}): string {
  // NUL is the placeholder delimiter, so it cannot survive in author text.
  const lines = source.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').split('\n');
  return renderBlocks(lines, options);
}
