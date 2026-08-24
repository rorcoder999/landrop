/**
 * The public landing page for `/s/:token` (§3.8, §4).
 *
 * Server-rendered, self-contained HTML. It cannot use the web client's bundle:
 * that bundle expects a device token and would 401 on its first request, and a
 * share recipient by definition has no token. So this is a small, separate
 * page carrying §8's palette inline.
 *
 * Everything interpolated into it goes through `escapeHtml` — a filename is
 * attacker-influenced input on a page served to strangers.
 */

import { formatBytes, formatWhen } from '@landrop/shared';

const ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);

/** §8's tokens, inlined. Both themes, light first. */
const STYLE = `
:root{--ground:#E9E7E0;--panel:#F7F6F2;--rule:#C6C3B8;--ink:#14181B;--ink-muted:#5C6469;
--cyano:#1E4E8C;--cyano-wash:#C9D6E8;--signal:#B84A16}
@media (prefers-color-scheme:dark){:root{--ground:#131619;--panel:#1A1F23;--rule:#2C3339;
--ink:#E6E4DD;--ink-muted:#8A9299;--cyano:#6FA3E0;--cyano-wash:#1E3550;--signal:#E2743C}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);
font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.45}
main{max-width:720px;margin:0 auto;padding:24px 16px}
.eyebrow{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-muted);
font-weight:600}
h1{font-size:18px;letter-spacing:.04em;margin:4px 0 16px}
.card{background:var(--panel);border:1px solid var(--rule);border-radius:4px;padding:16px}
.mono{font-family:ui-monospace,'SF Mono',Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.row{display:flex;align-items:center;gap:12px;padding:8px 0;
border-bottom:1px solid var(--rule);min-height:34px}
.row:last-child{border-bottom:0}
.row .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .size{color:var(--ink-muted);font-size:12px}
a{color:var(--cyano)}
.btn{display:inline-block;border:1px solid var(--rule);background:var(--panel);
color:var(--ink);border-radius:4px;padding:8px 14px;text-decoration:none;font-size:13px;
cursor:pointer}
.btn--primary{background:var(--cyano);border-color:var(--cyano);color:#fff}
input[type=password]{font:inherit;padding:8px;border:1px solid var(--rule);border-radius:4px;
background:var(--ground);color:var(--ink);width:100%}
.meta{color:var(--ink-muted);font-size:12px;margin-top:16px}
.error{color:var(--signal)}
form{display:grid;gap:12px}
`;

function shell(title, body) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<!-- A public page has no reason to be framed, and none to load anything remote. -->
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head><body><main>${body}</main></body></html>`;
}

/** A single shared file. */
export function renderFilePage({ token, name, size, mtime, allowDownload, serverName }) {
  const download = allowDownload
    ? `<p><a class="btn btn--primary" href="/s/${encodeURIComponent(token)}/download">Download</a></p>`
    : `<p class="meta">Downloading is turned off for this link.</p>`;

  return shell(
    name,
    `<span class="eyebrow">Shared from ${escapeHtml(serverName)}</span>
     <h1>${escapeHtml(name)}</h1>
     <div class="card">
       <div class="row"><span class="name mono">${escapeHtml(name)}</span>
       <span class="size mono">${escapeHtml(formatBytes(size))}</span></div>
       ${download}
     </div>
     <p class="meta">Modified ${escapeHtml(formatWhen(mtime))}. This is a read-only link.</p>`,
  );
}

/** A shared folder: read-only listing, one download link per file. */
export function renderFolderPage({ token, name, entries, allowDownload, serverName }) {
  const rows =
    entries.length === 0
      ? '<div class="row"><span class="name">Nothing here.</span></div>'
      : entries
          .map((entry) => {
            const label = `<span class="name mono">${escapeHtml(entry.name)}</span>`;
            const size = `<span class="size mono">${escapeHtml(
              entry.isDir ? 'folder' : formatBytes(entry.size),
            )}</span>`;
            // Only files are downloadable; a folder link would let a visitor
            // walk the tree, and a share is single-path scoped.
            const action =
              allowDownload && !entry.isDir
                ? `<a href="/s/${encodeURIComponent(token)}/download?f=${encodeURIComponent(
                    entry.name,
                  )}">Download</a>`
                : '';
            return `<div class="row">${label}${size}${action}</div>`;
          })
          .join('');

  const zip = allowDownload
    ? `<p style="margin-top:16px"><a class="btn btn--primary" href="/s/${encodeURIComponent(
        token,
      )}/download">Download all as zip</a></p>`
    : '';

  return shell(
    name,
    `<span class="eyebrow">Shared from ${escapeHtml(serverName)}</span>
     <h1>${escapeHtml(name)}</h1>
     <div class="card">${rows}</div>
     ${zip}
     <p class="meta">${entries.length} item${entries.length === 1 ? '' : 's'}. This is a read-only link.</p>`,
  );
}

/** The password gate. */
export function renderUnlockPage({ token, serverName, wrong = false }) {
  return shell(
    'Password required',
    `<span class="eyebrow">Shared from ${escapeHtml(serverName)}</span>
     <h1>This link needs a password</h1>
     <div class="card">
       <form method="POST" action="/s/${encodeURIComponent(token)}/unlock">
         ${wrong ? '<p class="error">That password is not right.</p>' : ''}
         <label>
           <span class="eyebrow">Password</span>
           <input type="password" name="password" autocomplete="current-password" autofocus required>
         </label>
         <button class="btn btn--primary" type="submit">Unlock</button>
       </form>
     </div>`,
  );
}

/** Gone, expired, or never existed — all one page, deliberately. */
export function renderGonePage(message) {
  return shell(
    'Link unavailable',
    `<h1>This link is not available</h1>
     <div class="card"><p>${escapeHtml(message)}</p></div>
     <p class="meta">If you were expecting a file, ask whoever sent the link for a new one.</p>`,
  );
}
