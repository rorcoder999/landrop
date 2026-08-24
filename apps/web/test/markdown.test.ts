/**
 * The markdown renderer feeds `dangerouslySetInnerHTML`, so the escaping tests
 * here are load-bearing, not decoration.
 */

import { describe, expect, it } from 'vitest';
import { renderMarkdown, resolveWithin, safeUrl } from '../src/lib/markdown.ts';

const render = (source: string, options = {}) => renderMarkdown(source, options);

describe('markdown — escaping', () => {
  it('renders raw HTML as text rather than markup', () => {
    const html = render('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('escapes attribute-breaking characters in text', () => {
    expect(render('a "b" & c')).toContain('a &quot;b&quot; &amp; c');
  });

  it('escapes inside code spans and fences', () => {
    expect(render('`<b>`')).toContain('<code>&lt;b&gt;</code>');
    expect(render('```\n<b>\n```')).toContain('<code>&lt;b&gt;\n</code>');
  });

  it('refuses javascript: and data: links', () => {
    const html = render('[x](javascript:alert(1)) ![y](data:text/html;base64,AAA)');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('<a href');
  });

  it('refuses protocol-relative URLs, which would leave the LAN unannounced', () => {
    expect(safeUrl('//evil.example/x')).toBeNull();
  });

  it('does not let a title attribute break out', () => {
    const html = render('[x](https://a.example "he said \\"hi\\"")');
    const title = /title="([^"]*)"/.exec(html)?.[1] as string;
    // The quotes the author typed survive as entities, so the attribute cannot
    // be closed early and nothing after it is read as markup.
    expect(title).toContain('&quot;');
    expect(html).toContain('>x</a>');
  });

  it('gives external links a safe rel', () => {
    expect(render('[x](https://a.example)')).toContain('rel="noreferrer noopener"');
  });
});

describe('markdown — blocks', () => {
  it('renders ATX headings with an id', () => {
    expect(render('# Hello World')).toBe('<h1 id="hello-world">Hello World</h1>');
  });

  it('renders setext headings', () => {
    expect(render('Title\n=====')).toContain('<h1 id="title">Title</h1>');
    expect(render('Title\n-----')).toContain('<h2 id="title">Title</h2>');
  });

  it('renders paragraphs and thematic breaks', () => {
    expect(render('one\n\ntwo')).toBe('<p>one</p>\n<p>two</p>');
    expect(render('---')).toBe('<hr />');
  });

  it('keeps the info string of a fence as a language class', () => {
    expect(render('```ts\nconst a = 1;\n```')).toContain('<code class="language-ts">');
  });

  it('renders an indented code block', () => {
    expect(render('    const a = 1;')).toBe('<pre><code>const a = 1;\n</code></pre>');
  });

  it('renders blockquotes, and blocks inside them', () => {
    const html = render('> quoted\n> # inside');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<h1 id="inside">inside</h1>');
  });

  it('renders a tight bullet list without paragraph wrappers', () => {
    expect(render('- one\n- two')).toBe('<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
  });

  it('renders a loose list with paragraph wrappers', () => {
    expect(render('- one\n\n- two')).toContain('<li><p>one</p></li>');
  });

  it('renders an ordered list, honouring its start number', () => {
    expect(render('3. three\n4. four')).toContain('<ol start="3">');
  });

  it('nests lists by indentation', () => {
    const html = render('- outer\n  - inner');
    expect(html).toContain('<ul>\n<li>outer\n<ul>\n<li>inner</li>\n</ul></li>');
  });

  it('renders task list items as disabled checkboxes', () => {
    const html = render('- [x] done\n- [ ] not');
    expect(html).toContain('<input type="checkbox" disabled checked />');
    expect(html).toContain('<input type="checkbox" disabled />');
  });

  it('renders a GFM table with alignment', () => {
    const html = render('| a | b |\n| :-- | --: |\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th style="text-align:left">a</th>');
    expect(html).toContain('<th style="text-align:right">b</th>');
    expect(html).toContain('<td style="text-align:right">2</td>');
  });

  it('leaves a pipe-bearing paragraph alone when there is no delimiter row', () => {
    expect(render('a | b\nc | d')).toContain('<p>');
  });
});

describe('markdown — inline', () => {
  it('renders emphasis, strong, and both at once', () => {
    expect(render('*a*')).toContain('<em>a</em>');
    expect(render('**a**')).toContain('<strong>a</strong>');
    expect(render('***a***')).toContain('<strong><em>a</em></strong>');
    expect(render('__a__')).toContain('<strong>a</strong>');
    expect(render('~~a~~')).toContain('<del>a</del>');
  });

  it('does not turn snake_case into emphasis', () => {
    expect(render('a_b_c')).toContain('a_b_c');
    expect(render('a_b_c')).not.toContain('<em>');
  });

  it('honours backslash escapes', () => {
    expect(render('\\*not em\\*')).toContain('*not em*');
    expect(render('\\*not em\\*')).not.toContain('<em>');
  });

  it('leaves emphasis markers inside code spans alone', () => {
    expect(render('`a *b* c`')).toContain('<code>a *b* c</code>');
  });

  it('renders images', () => {
    expect(render('![alt](https://a.example/x.png)')).toContain(
      '<img src="https://a.example/x.png" alt="alt" loading="lazy" />',
    );
  });

  it('renders angle and bare autolinks', () => {
    expect(render('<https://a.example>')).toContain('href="https://a.example"');
    expect(render('see https://a.example now')).toContain('href="https://a.example"');
  });

  it('does not autolink a trailing sentence period into the URL', () => {
    expect(render('go to https://a.example/x.')).toContain('href="https://a.example/x"');
  });

  it('handles brackets and parens inside links', () => {
    const html = render('[a [b] c](https://a.example/x(1))');
    expect(html).toContain('href="https://a.example/x(1)"');
    expect(html).toContain('>a [b] c</a>');
  });

  it('turns a two-space line ending into a break', () => {
    expect(render('a  \nb')).toContain('<br />');
  });
});

describe('markdown — relative targets', () => {
  it('hands relative link and image targets to the resolver', () => {
    const seen: string[] = [];
    const html = render('[a](./notes.md) ![b](pic.png)', {
      resolveLink: (target: string) => {
        seen.push(target);
        return `/api/file?path=${target}`;
      },
    });
    expect(seen).toEqual(['./notes.md', 'pic.png']);
    expect(html).toContain('href="/api/file?path=./notes.md"');
    expect(html).toContain('src="/api/file?path=pic.png"');
  });

  it('renders a link inert when the resolver declines it', () => {
    const html = render('[a](../outside.md)', { resolveLink: () => null });
    expect(html).not.toContain('<a ');
    expect(html).toContain('a');
  });

  it('leaves in-document anchors alone', () => {
    expect(render('[a](#section)', { resolveLink: () => null })).toContain('href="#section"');
  });
});

describe('resolveWithin', () => {
  it('joins a target onto the document folder', () => {
    expect(resolveWithin('docs/guide', 'pic.png')).toBe('docs/guide/pic.png');
    expect(resolveWithin('docs/guide', './pic.png')).toBe('docs/guide/pic.png');
    expect(resolveWithin('', 'pic.png')).toBe('pic.png');
  });

  it('walks up, but never out of the root', () => {
    expect(resolveWithin('docs/guide', '../pic.png')).toBe('docs/pic.png');
    expect(resolveWithin('docs/guide', '../../pic.png')).toBe('pic.png');
    expect(resolveWithin('docs/guide', '../../../pic.png')).toBeNull();
    expect(resolveWithin('', '../pic.png')).toBeNull();
  });

  it('reads a leading slash as root-relative, not filesystem-absolute', () => {
    expect(resolveWithin('docs/guide', '/pic.png')).toBe('pic.png');
  });

  it('drops the query and fragment, which name nothing on disk', () => {
    expect(resolveWithin('docs', 'pic.png?v=2')).toBe('docs/pic.png');
    expect(resolveWithin('docs', 'other.md#section')).toBe('docs/other.md');
  });

  it('refuses a target that resolves to the root itself', () => {
    expect(resolveWithin('docs', '..')).toBeNull();
  });
});
