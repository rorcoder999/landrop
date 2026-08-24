/**
 * Extension → MIME type and coarse kind.
 *
 * A hand-kept table rather than a dependency: the list drives icons, preview
 * choice and search filters, and it is small enough that carrying `mime-db`
 * (a megabyte of JSON) for it would be a poor trade.
 */

import path from 'node:path';
import { FileKind } from '@landrop/shared';

/** ext -> [mime, kind] */
const TABLE = new Map(
  Object.entries({
    // images
    jpg: ['image/jpeg', FileKind.IMAGE],
    jpeg: ['image/jpeg', FileKind.IMAGE],
    png: ['image/png', FileKind.IMAGE],
    gif: ['image/gif', FileKind.IMAGE],
    webp: ['image/webp', FileKind.IMAGE],
    avif: ['image/avif', FileKind.IMAGE],
    bmp: ['image/bmp', FileKind.IMAGE],
    ico: ['image/x-icon', FileKind.IMAGE],
    svg: ['image/svg+xml', FileKind.IMAGE],
    tif: ['image/tiff', FileKind.IMAGE],
    tiff: ['image/tiff', FileKind.IMAGE],
    heic: ['image/heic', FileKind.IMAGE],
    heif: ['image/heif', FileKind.IMAGE],
    // raw photography
    dng: ['image/x-adobe-dng', FileKind.IMAGE],
    cr2: ['image/x-canon-cr2', FileKind.IMAGE],
    nef: ['image/x-nikon-nef', FileKind.IMAGE],
    arw: ['image/x-sony-arw', FileKind.IMAGE],

    // video
    mp4: ['video/mp4', FileKind.VIDEO],
    m4v: ['video/x-m4v', FileKind.VIDEO],
    mkv: ['video/x-matroska', FileKind.VIDEO],
    webm: ['video/webm', FileKind.VIDEO],
    mov: ['video/quicktime', FileKind.VIDEO],
    avi: ['video/x-msvideo', FileKind.VIDEO],
    wmv: ['video/x-ms-wmv', FileKind.VIDEO],
    flv: ['video/x-flv', FileKind.VIDEO],
    mpg: ['video/mpeg', FileKind.VIDEO],
    mpeg: ['video/mpeg', FileKind.VIDEO],
    m2ts: ['video/mp2t', FileKind.VIDEO],

    // audio
    mp3: ['audio/mpeg', FileKind.AUDIO],
    m4a: ['audio/mp4', FileKind.AUDIO],
    aac: ['audio/aac', FileKind.AUDIO],
    flac: ['audio/flac', FileKind.AUDIO],
    wav: ['audio/wav', FileKind.AUDIO],
    ogg: ['audio/ogg', FileKind.AUDIO],
    oga: ['audio/ogg', FileKind.AUDIO],
    opus: ['audio/opus', FileKind.AUDIO],
    wma: ['audio/x-ms-wma', FileKind.AUDIO],
    aiff: ['audio/aiff', FileKind.AUDIO],

    // documents
    pdf: ['application/pdf', FileKind.PDF],
    doc: ['application/msword', FileKind.OTHER],
    docx: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      FileKind.OTHER,
    ],
    xls: ['application/vnd.ms-excel', FileKind.OTHER],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', FileKind.OTHER],
    ppt: ['application/vnd.ms-powerpoint', FileKind.OTHER],
    pptx: [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      FileKind.OTHER,
    ],
    epub: ['application/epub+zip', FileKind.OTHER],

    // text
    txt: ['text/plain', FileKind.TEXT],
    md: ['text/markdown', FileKind.TEXT],
    markdown: ['text/markdown', FileKind.TEXT],
    log: ['text/plain', FileKind.TEXT],
    csv: ['text/csv', FileKind.TEXT],
    tsv: ['text/tab-separated-values', FileKind.TEXT],
    rtf: ['application/rtf', FileKind.TEXT],

    // code
    js: ['text/javascript', FileKind.CODE],
    mjs: ['text/javascript', FileKind.CODE],
    cjs: ['text/javascript', FileKind.CODE],
    // `.ts` is ambiguous: MPEG transport stream or TypeScript. On a file
    // manager for a developer's laptop TypeScript is the likelier meaning, and
    // mislabelling source as video costs an attempted decode of the whole file.
    ts: ['text/typescript', FileKind.CODE],
    tsx: ['text/typescript', FileKind.CODE],
    jsx: ['text/javascript', FileKind.CODE],
    json: ['application/json', FileKind.CODE],
    jsonc: ['application/json', FileKind.CODE],
    html: ['text/html', FileKind.CODE],
    htm: ['text/html', FileKind.CODE],
    css: ['text/css', FileKind.CODE],
    scss: ['text/x-scss', FileKind.CODE],
    xml: ['application/xml', FileKind.CODE],
    yaml: ['application/yaml', FileKind.CODE],
    yml: ['application/yaml', FileKind.CODE],
    toml: ['application/toml', FileKind.CODE],
    ini: ['text/plain', FileKind.CODE],
    sh: ['application/x-sh', FileKind.CODE],
    bash: ['application/x-sh', FileKind.CODE],
    ps1: ['application/x-powershell', FileKind.CODE],
    bat: ['application/x-bat', FileKind.CODE],
    py: ['text/x-python', FileKind.CODE],
    rb: ['text/x-ruby', FileKind.CODE],
    go: ['text/x-go', FileKind.CODE],
    rs: ['text/x-rust', FileKind.CODE],
    java: ['text/x-java', FileKind.CODE],
    c: ['text/x-c', FileKind.CODE],
    h: ['text/x-c', FileKind.CODE],
    cpp: ['text/x-c++', FileKind.CODE],
    hpp: ['text/x-c++', FileKind.CODE],
    cs: ['text/x-csharp', FileKind.CODE],
    php: ['text/x-php', FileKind.CODE],
    sql: ['application/sql', FileKind.CODE],
    swift: ['text/x-swift', FileKind.CODE],
    kt: ['text/x-kotlin', FileKind.CODE],

    // archives
    zip: ['application/zip', FileKind.ARCHIVE],
    tar: ['application/x-tar', FileKind.ARCHIVE],
    gz: ['application/gzip', FileKind.ARCHIVE],
    tgz: ['application/gzip', FileKind.ARCHIVE],
    bz2: ['application/x-bzip2', FileKind.ARCHIVE],
    xz: ['application/x-xz', FileKind.ARCHIVE],
    '7z': ['application/x-7z-compressed', FileKind.ARCHIVE],
    rar: ['application/vnd.rar', FileKind.ARCHIVE],
    iso: ['application/x-iso9660-image', FileKind.ARCHIVE],
  }),
);

export const DEFAULT_MIME = 'application/octet-stream';

/** Lower-case extension without the dot. Dotfiles have no extension. */
export function extensionOf(name) {
  const ext = path.extname(name);
  if (!ext || ext === name) return '';
  return ext.slice(1).toLowerCase();
}

/**
 * @param {string} name
 * @param {boolean} isDir
 * @returns {{ ext: string, mime: string, kind: import('@landrop/shared').FileKind }}
 */
export function classify(name, isDir) {
  if (isDir) return { ext: '', mime: 'inode/directory', kind: FileKind.DIR };
  const ext = extensionOf(name);
  const hit = TABLE.get(ext);
  if (!hit) return { ext, mime: DEFAULT_MIME, kind: FileKind.OTHER };
  return { ext, mime: hit[0], kind: hit[1] };
}

/** Types a text editor should open. Used by preview and the `text` filter. */
export function isTextual(kind) {
  return kind === FileKind.TEXT || kind === FileKind.CODE;
}
