import { useEffect } from 'react';
import { useUpload } from './useUpload.ts';

/**
 * §6: Ctrl+V carrying image data creates a timestamped PNG in the current
 * folder.
 *
 * This listens for the `paste` event rather than the keystroke, because only
 * the event carries the clipboard payload. Ctrl+V with *files* on LANDROP's own
 * clipboard is a different thing entirely and is handled in useKeyboard — a
 * paste event with no image simply falls through to it.
 */
export function usePasteUpload(): void {
  const upload = useUpload();

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      // Never steal a paste aimed at a text field or the editor.
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.closest('.cm-editor'))
      ) {
        return;
      }

      const items = Array.from(event.clipboardData?.items ?? []);
      const images = items.filter((item) => item.type.startsWith('image/'));
      if (images.length === 0) return;

      event.preventDefault();

      const stamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .replace('T', ' ')
        .slice(0, 19);

      const files = images
        .map((item, index) => {
          const blob = item.getAsFile();
          if (!blob) return null;
          const extension = item.type.split('/')[1]?.split('+')[0] ?? 'png';
          const suffix = images.length > 1 ? ` (${index + 1})` : '';
          return {
            file: new File([blob], `Pasted ${stamp}${suffix}.${extension}`, { type: item.type }),
            relativePath: '',
          };
        })
        .filter((entry): entry is { file: File; relativePath: string } => entry !== null);

      void upload(files);
    }

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [upload]);
}
