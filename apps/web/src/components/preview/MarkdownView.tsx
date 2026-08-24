/**
 * The rendered half of §6's markdown rendered/source toggle.
 *
 * Relative links and images resolve against the folder the document lives in
 * and become /api/file URLs, so a README's screenshots actually appear. A
 * target that would climb out of the root resolves to null and the renderer
 * leaves it inert — the server would refuse it anyway with PATH_ESCAPE, but
 * there is no reason to render a link that is known to be dead.
 */

import { useEffect, useMemo, useState } from 'react';
import { api, fileUrl } from '../../api/client.ts';
import { renderMarkdown, resolveWithin } from '../../lib/markdown.ts';

interface Props {
  root: string;
  path: string;
}

export function MarkdownView({ root, path }: Props) {
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setError(null);
    api
      .text(root, path)
      .then((file) => {
        if (!cancelled) setSource(file.content);
      })
      .catch((cause: Error) => {
        if (!cancelled) setError(cause.message);
      });
    return () => {
      cancelled = true;
    };
  }, [root, path]);

  const html = useMemo(() => {
    if (source === null) return '';
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const resolve = (target: string) => {
      const within = resolveWithin(dir, target);
      return within === null ? null : fileUrl(root, within);
    };
    return renderMarkdown(source, { resolveLink: resolve, resolveImage: resolve });
  }, [source, root, path]);

  if (error) {
    return (
      <div className="empty">
        <p>{error}</p>
      </div>
    );
  }

  if (source === null) return <div className="empty mono">Reading…</div>;

  return (
    <div className="markdown" aria-label={`Rendered ${path}`}>
      {/* Safe by construction: every text run is escaped and every URL screened
          in lib/markdown.ts, which never passes author HTML through. */}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
