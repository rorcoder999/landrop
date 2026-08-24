/**
 * PDF preview via pdf.js (§6).
 *
 * The worker is imported with Vite's `?url` so it is bundled and served from
 * this origin — a LAN-only server must not depend on a CDN for a viewer.
 */

import { useEffect, useRef, useState } from 'react';
import { fileUrl } from '../../api/client.ts';

export function PdfView({ root, path }: { root: string; path: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const docRef = useRef<{ numPages: number; getPage: (n: number) => Promise<unknown> } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

        const task = pdfjs.getDocument({ url: fileUrl(root, path) });
        const doc = await task.promise;
        if (cancelled) return;
        docRef.current = doc as never;
        setPages(doc.numPages);
        setPage(1);
      } catch (cause) {
        if (!cancelled) setError((cause as Error).message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [root, path]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const doc = docRef.current as never as {
        getPage(n: number): Promise<{
          getViewport(options: { scale: number }): { width: number; height: number };
          render(options: unknown): { promise: Promise<void> };
        }>;
      } | null;
      if (!doc || !container.current) return;

      const pdfPage = await doc.getPage(page);
      if (cancelled || !container.current) return;

      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) return;

      // Fit the width of the stage, and render at device pixel ratio so the
      // type stays crisp rather than resampled.
      const base = pdfPage.getViewport({ scale: 1 });
      const available = container.current.clientWidth - 32;
      const scale = Math.min(2, Math.max(0.4, available / base.width));
      const viewport = pdfPage.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;

      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      context.scale(ratio, ratio);

      await pdfPage.render({ canvasContext: context, viewport }).promise;
      if (cancelled || !container.current) return;

      container.current.replaceChildren(canvas);
    })();

    return () => {
      cancelled = true;
    };
  }, [page, pages]);

  if (error) {
    return (
      <div className="empty">
        <p>This PDF could not be opened.</p>
        <span className="mono">{error}</span>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gridTemplateRows: 'minmax(0,1fr) auto', height: '100%' }}>
      <div ref={container} style={{ overflow: 'auto', display: 'grid', justifyItems: 'center', padding: 16 }} />
      <div className="overlay-foot" style={{ justifyContent: 'center' }}>
        <button
          type="button"
          className="btn"
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
        >
          Previous
        </button>
        <span className="mono">
          {page} / {pages || '—'}
        </span>
        <button
          type="button"
          className="btn"
          disabled={page >= pages}
          onClick={() => setPage((current) => Math.min(pages, current + 1))}
        >
          Next
        </button>
      </div>
    </div>
  );
}
